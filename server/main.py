"""讲透 · 本地服务

职责：
1. /ws/asr    —— 麦克风 PCM 流进，实时文字流出（sherpa-onnx 流式识别）
2. /api/ask   —— 答疑，带 SymPy 工具验算
3. /api/quiz  —— 出题，自动验答案
4. /api/lesson —— 把一段知识点生成可播放的剧本 JSON

启动：python -m server.main   或   uvicorn server.main:app --port 8000
"""

from __future__ import annotations

import asyncio
import json
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from . import asr as asr_mod
from . import config, llm, store

_asr_state = {"loaded": False, "error": None, "loading": False}


def _preload_asr():
    _asr_state["loading"] = True
    try:
        asr_mod.get_recognizer()
        _asr_state["loaded"] = True
    except Exception as e:  # noqa: BLE001
        _asr_state["error"] = str(e)
    finally:
        _asr_state["loading"] = False


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 后台预热模型，不阻塞服务启动
    if config.asr_ready():
        threading.Thread(target=_preload_asr, daemon=True).start()
    yield


app = FastAPI(title="讲透", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "asr": {
            "available": config.ASR_AVAILABLE,
            "ready": config.asr_ready(),
            "loaded": _asr_state["loaded"],
            "loading": _asr_state["loading"],
            "error": _asr_state["error"],
            "dir": str(config.ASR_DIR),
        },
        "llm": {"ready": config.llm_ready(), "model": config.LLM_MODEL},
    }


# ------------------------------------------------------------ 语音识别

@app.websocket("/ws/asr")
async def ws_asr(ws: WebSocket):
    await ws.accept()

    if not config.asr_ready():
        hint = "请先放置语音模型，或直接打字提问" if config.ASR_AVAILABLE else "轻量版支持打字提问，语音输入请使用完整版"
        await ws.send_json({"type": "error", "error": hint})
        await ws.close()
        return

    if not _asr_state["loaded"]:
        if not _asr_state["loading"] and not _asr_state["error"]:
            threading.Thread(target=_preload_asr, daemon=True).start()
        await ws.send_json({"type": "status", "text": "模型加载中"})
        for _ in range(120):  # 最多等 60 秒
            if _asr_state["loaded"] or _asr_state["error"]:
                break
            await asyncio.sleep(0.5)
        if _asr_state["error"]:
            await ws.send_json({"type": "error", "error": _asr_state["error"]})
            await ws.close()
            return

    try:
        session = asr_mod.AsrSession()
    except Exception as e:  # noqa: BLE001
        await ws.send_json({"type": "error", "error": f"识别器初始化失败：{e}"})
        await ws.close()
        return

    await ws.send_json({"type": "status", "text": "ready"})
    try:
        while True:
            msg = await ws.receive()
            if msg.get("type") == "websocket.disconnect":
                break
            if msg.get("bytes"):
                text = await asyncio.to_thread(session.feed, msg["bytes"])
                if text is not None:
                    await ws.send_json({"type": "partial", "text": text})
            elif msg.get("text"):
                try:
                    data = json.loads(msg["text"])
                except json.JSONDecodeError:
                    continue
                if data.get("type") == "end":
                    final = await asyncio.to_thread(session.finish)
                    await ws.send_json({"type": "final", "text": final})
                    break
    except WebSocketDisconnect:
        pass
    except Exception as e:  # noqa: BLE001
        try:
            await ws.send_json({"type": "error", "error": str(e)})
        except Exception:
            pass
    finally:
        try:
            await ws.close()
        except Exception:
            pass


# ------------------------------------------------------------ 答疑

class Turn(BaseModel):
    q: str
    a: str


class AskBody(BaseModel):
    history: tuple[Turn, ...] = ()
    question: str
    cardText: str = ""
    cardId: str = ""
    lessonId: str = ""
    subject: str = "math"
    # 学生手写标注后的板书截图，data URL 形式，可选
    image: str | None = None


@app.post("/api/ask")
async def api_ask(body: AskBody):
    if not body.question.strip():
        return JSONResponse({"answer": "没听到声音，再说一次？"}, status_code=200)
    if not config.llm_ready():
        return JSONResponse(
            {
                "answer": "请在右上角「设置」接入模型，再来提问。",
                "error": "no_api_key",
            }
        )
    try:
        text = await llm.answer(
            question=body.question,
            card_text=body.cardText,
            subject=body.subject,
            image=body.image,
            history=[{"role": role, "content": text[:600]} for turn in body.history[-3:]
                     for role, text in (("user", turn.q), ("assistant", turn.a))],
        )
        return {"answer": text}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"answer": f"出了点问题：{e}", "error": str(e)}, status_code=200)


# ------------------------------------------------------------ 出题

class QuizBody(BaseModel):
    topic: str
    level: int = Field(default=1, ge=1, le=4)
    source: str = ""


@app.post("/api/quiz")
async def api_quiz(body: QuizBody):
    if not config.llm_ready():
        return JSONResponse({"error": "没有配置模型密钥"}, status_code=200)
    try:
        return await llm.make_quiz(body.topic, body.level, body.source)
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"error": str(e)}, status_code=200)


# ------------------------------------------------------------ 生成课件

class LessonBody(BaseModel):
    mode: str = Field(default="live", pattern="^(live|full)$")
    search: bool = False
    input: str
    subject: str = "math"


@app.post("/api/lesson")
async def api_lesson(body: LessonBody):
    """输入一段题目或知识点，返回可直接播放的剧本 JSON。"""
    from . import script_gen

    if not body.input.strip():
        return JSONResponse({"error": "没有内容"}, status_code=200)
    if not config.llm_ready():
        return JSONResponse(
            {"error": "没有配置模型密钥。在 server/.env 里填 JIANGTU_API_KEY。"},
            status_code=200,
        )
    try:
        lesson = await script_gen.generate_lesson(body.input, body.subject)
        # 校验过了才给前端
        problems = script_gen.validate_script(lesson)
        return {"lesson": lesson, "problems": problems}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"error": str(e)}, status_code=200)


class CheckBody(BaseModel):
    question: str
    standard: str
    user: str


@app.post("/api/quiz/check")
async def api_quiz_check(body: CheckBody):
    """判题：先试符号比较，判不了再问模型。"""
    if not config.llm_ready():
        # 没有模型时至少能做符号判等，别让练习功能整个哑掉
        from .llm import _try_symbolic

        r = await asyncio.to_thread(_try_symbolic, body.user, body.standard)
        if r is True:
            return {"correct": True, "feedback": "对。"}
        if r is False:
            return {"correct": False, "feedback": "和标准答案不一样。"}
        return {"error": "请在设置中接入模型，再批改复杂答案。"}
    try:
        return await llm.check_answer(body.question, body.standard, body.user)
    except Exception as e:  # noqa: BLE001
        return {"error": f"暂时无法批改：{e}"}


# ------------------------------------------------------------ 语音合成

class TTSBody(BaseModel):
    text: str
    voice: str = "zh-CN-XiaoxiaoNeural"
    rate: str = "+8%"


@app.post("/api/tts")
async def api_tts(body: TTSBody):
    """用 edge-tts 合成中文语音（晓晓），比系统自带的声音自然很多。"""
    if not body.text.strip():
        return JSONResponse({"error": "空文本"}, status_code=400)
    try:
        import io

        import edge_tts

        comm = edge_tts.Communicate(body.text.strip(), body.voice, rate=body.rate)
        buf = io.BytesIO()
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                buf.write(chunk["data"])
        if not buf.getvalue():
            return JSONResponse({"error": "合成结果为空"}, status_code=500)
        return Response(content=buf.getvalue(), media_type="audio/mpeg")
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"error": f"TTS 失败：{e}"}, status_code=500)


@app.get("/api/voices")
async def api_voices():
    return {
        "voices": [
            {"id": "zh-CN-XiaoxiaoNeural", "name": "晓晓 · 女声，温和"},
            {"id": "zh-CN-YunxiNeural", "name": "云希 · 男声，年轻"},
            {"id": "zh-CN-YunjianNeural", "name": "云健 · 男声，沉稳"},
            {"id": "zh-CN-XiaoyiNeural", "name": "晓伊 · 女声，活泼"},
        ]
    }


@app.post("/api/lesson/stream")
async def api_lesson_stream(body: LessonBody):
    """流式生成：每写一段就推一条进度，前端能实时看到在动。"""
    from . import script_gen

    if not body.input.strip():
        return JSONResponse({"error": "没有内容"}, status_code=200)

    async def gen():
        try:
            from .live import stream_lesson

            stream = script_gen.generate_lesson_stream if body.mode == "full" else stream_lesson
            async for evt in stream(body.input.strip(), body.subject, body.search):
                yield json.dumps(evt, ensure_ascii=False) + "\n"
        except Exception as e:  # noqa: BLE001
            yield json.dumps({"type": "error", "message": str(e)}, ensure_ascii=False) + "\n"

    return StreamingResponse(
        gen(),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ------------------------------------------------------------ 验算（给前端自检 / 调试）

class VerifyBody(BaseModel):
    lhs: str
    rhs: str


@app.post("/api/verify")
async def api_verify(body: VerifyBody):
    def verify():
        from .tools import verify_identity
        return verify_identity(body.lhs, body.rhs)

    return await asyncio.to_thread(verify)


# ------------------------------------------------------------ 配置（密钥）

ENV_PATH = config.ENV_PATH
_ENV_KEYS = {"api_key": "JIANGTU_API_KEY", "base_url": "JIANGTU_BASE_URL", "model": "JIANGTU_MODEL"}


class ConfigBody(BaseModel):
    clear_key: bool = False
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None


def _mask(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "****"
    return f"{key[:4]}…{key[-4:]}"


def _save_env(updates: dict[str, str]) -> None:
    from dotenv import set_key

    ENV_PATH.parent.mkdir(parents=True, exist_ok=True)
    for field, value in updates.items():
        ok, _, _ = set_key(str(ENV_PATH), _ENV_KEYS[field], value, quote_mode="always")
        if not ok:
            raise OSError("写入配置失败")


@app.get("/api/config")
async def get_config():
    return {
        "llm_ready": config.llm_ready(),
        "base_url": config.LLM_BASE_URL,
        "model": config.LLM_MODEL,
        "key_hint": _mask(config.LLM_API_KEY),
        "env_path": str(ENV_PATH),
    }


@app.post("/api/config")
async def set_config(body: ConfigBody):
    """存到 .env 并立刻生效，不用重启服务。"""
    updates: dict[str, str] = {}
    if body.api_key is not None and body.api_key.strip():
        updates["api_key"] = body.api_key.strip()
    if body.base_url is not None and body.base_url.strip():
        updates["base_url"] = body.base_url.strip().rstrip("/")
    if body.model is not None and body.model.strip():
        updates["model"] = body.model.strip()

    if any("\n" in value or "\r" in value for value in updates.values()):
        return JSONResponse({"ok": False, "error": "请去掉配置里的换行符"}, status_code=400)
    if "base_url" in updates:
        from urllib.parse import urlsplit
        try:
            url = urlsplit(updates["base_url"])
            if not url.hostname or url.scheme not in ("http", "https") or url.query or url.fragment:
                raise ValueError()
            _ = url.port
        except ValueError:
            return JSONResponse({"ok": False, "error": "请填写完整的模型接口地址"}, status_code=400)
    if body.clear_key or ("api_key" not in updates and "base_url" in updates
                          and updates["base_url"] != config.LLM_BASE_URL.rstrip("/")):
        updates["api_key"] = ""

    if not updates:
        return JSONResponse({"ok": False, "error": "没有要保存的内容"}, status_code=400)

    try:
        _save_env(updates)
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": f"写配置文件失败：{e}"}, status_code=500)

    # 热更新内存里的配置
    if "api_key" in updates:
        config.LLM_API_KEY = updates["api_key"]
    if "base_url" in updates:
        config.LLM_BASE_URL = updates["base_url"]
    if "model" in updates:
        config.LLM_MODEL = updates["model"]

    return {
        "ok": True,
        "llm_ready": config.llm_ready(),
        "base_url": config.LLM_BASE_URL,
        "model": config.LLM_MODEL,
        "key_hint": _mask(config.LLM_API_KEY),
    }


@app.post("/api/config/test")
async def test_config():
    """发一个极小的请求，检查 key、余额、模型名到底哪一环有问题。"""
    if not config.llm_ready():
        return {"ok": False, "detail": "还没填 API Key"}
    try:
        data = await llm._chat(
            [{"role": "user", "content": "只回一个字：好"}], temperature=0
        )
        txt = (data["choices"][0]["message"].get("content") or "").strip()
        return {"ok": True, "detail": f"通了，模型回了「{txt[:12]}」"}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "detail": str(e)}


class ImageBody(BaseModel):
    image: str


@app.post("/api/vision/read")
async def api_vision_read(body: ImageBody):
    """把题目照片转成文字，给用户改一改再生成课件。"""
    if not body.image.startswith("data:image/"):
        return JSONResponse({"error": "图片格式不对"}, status_code=400)
    if not config.llm_ready():
        return JSONResponse({"error": "没有配置模型密钥"})
    try:
        text = await llm.read_image(body.image)
        return {"text": text}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"error": str(e)})


# ------------------------------------------------------------ 课件库

@app.get("/api/lessons")
async def api_lessons():
    return {"lessons": store.list_lessons()}


@app.get("/api/lessons/{file_id}")
async def api_get_lesson(file_id: str):
    lesson = store.get_lesson(file_id)
    if not lesson:
        return JSONResponse({"error": "没找到这个课件"}, status_code=404)
    return {"lesson": lesson}


class SaveLessonBody(BaseModel):
    lesson: dict
    source: str = ""


@app.post("/api/lessons")
async def api_save_lesson(body: SaveLessonBody):
    try:
        item = store.save_lesson(body.lesson, body.source)
        return {"ok": True, "item": item}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": str(e)}, status_code=200)


@app.delete("/api/lessons/{file_id}")
async def api_delete_lesson(file_id: str):
    return {"ok": store.delete_lesson(file_id)}


class RenameBody(BaseModel):
    title: str


@app.post("/api/lessons/{file_id}/rename")
async def api_rename_lesson(file_id: str, body: RenameBody):
    return {"ok": store.rename_lesson(file_id, body.title)}


# ------------------------------------------------------------ 学情

class AttemptBody(BaseModel):
    topic: str = ""
    question: str = ""
    user: str = ""
    correct: bool = False
    level: int = 1


@app.post("/api/progress")
async def api_add_attempt(body: AttemptBody):
    store.add_attempt(body.model_dump())
    return {"ok": True}


@app.get("/api/progress")
async def api_progress():
    return store.progress_stats()


@app.delete("/api/progress")
async def api_clear_progress():
    store.clear_progress()
    return {"ok": True}


# ------------------------------------------------------------ 自定义提示词

@app.get("/api/prompts")
async def api_get_prompts():
    """返回两份提示词的默认值和当前值，前端可以整段编辑。"""
    from . import llm as _llm, script_gen as _sg

    def pack(name: str, default: str):
        custom = store.get_custom_prompt(name)
        return {
            "default": default,
            "current": custom or default,
            "isCustom": bool(custom),
        }

    return {
        "teacher": pack("teacher", _llm.DEFAULT_TEACHER_PROMPT),
        "lesson": pack("lesson", _sg.DEFAULT_LESSON_PROMPT),
    }


class PromptsBody(BaseModel):
    teacher: str | None = None
    lesson: str | None = None


@app.post("/api/prompts")
async def api_set_prompts(body: PromptsBody):
    """保存。传空字符串表示恢复默认。"""
    changed = []
    for name in ("teacher", "lesson"):
        val = getattr(body, name)
        if val is None:
            continue
        if val.strip():
            store.set_custom_prompt(name, val)
        else:
            store.clear_custom_prompt(name)
        changed.append(name)
    return {"ok": True, "changed": changed}


@app.delete("/api/prompts/{name}")
async def api_reset_prompt(name: str):
    if name not in ("teacher", "lesson"):
        return JSONResponse({"ok": False, "error": "没有这个提示词"}, status_code=400)
    store.clear_custom_prompt(name)
    return {"ok": True}


# ------------------------------------------------------------ 静态资源

def _base_dir() -> Path:
    """打包后资源在 _MEIPASS，开发时在项目根。"""
    import sys as _sys

    if getattr(_sys, "frozen", False):
        return Path(getattr(_sys, "_MEIPASS", Path(_sys.executable).parent))
    return Path(__file__).parent.parent


DIST = _base_dir() / "dist"


@app.get("/{full_path:path}")
async def serve_front(full_path: str):
    """生产模式：把所有非 API 路径都交给 dist（前端构建产物）。

    静态文件（js/css/字体/worklet）按实际文件返回，其余走 index.html 单页路由。
    """
    if full_path:
        target = (DIST / full_path).resolve()
        try:
            inside = DIST.resolve() in target.parents
        except Exception:
            inside = False
        if inside and target.is_file():
            return FileResponse(target)

    index = DIST / "index.html"
    if index.exists():
        return FileResponse(index)
    return JSONResponse(
        {
            "msg": "前端还没构建",
            "hint": "在项目目录跑 npm run build，或者开发时用 http://localhost:5173",
        }
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("server.main:app", host="127.0.0.1", port=8000, reload=False)
