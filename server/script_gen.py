"""把知识点 / 题目变成可播放的剧本（Lesson JSON）。

这是"AI 输出动画像输出文字一样简单"的实现：
模型不生成视频，只生成一份声明式 JSON，前端拿它演。
所以一次输出的 token 量跟写一段文字差不多，改一个字也只是改一个字。
"""

from __future__ import annotations

import json
from typing import Any

from . import config, llm
from .engine_check import validate_script

DSL_DOC = r"""
你输出的东西是一份"讲课剧本"，前端会拿它渲染成带动画的板书。
画布逻辑坐标固定 1280 x 720，左上角是 (0,0)。

# 整体结构
{
  "title": "课件标题",
  "subject": "math",
  "grade": "初二",
  "cards": [ ...卡片... ]
}

一张卡片 = 一个镜头 = 一段话。每张卡 8~18 秒，不要超过 20 秒。
整个课件 **4~6 张卡**，每张卡的 items **不超过 7 个**。
宁可少画一点，也不要写一大坨 —— 输出太长会被截断，整份就废了。

# 卡片
{
  "id": "c1",
  "title": "这一段讲什么（6字以内）",
  "duration": 12,
  "narration": "老师在这里说的话，口语，短句，20~60 字",
  "items": [ ...画面元素... ],
  "focus": [ ...教棍指令... ]
}

duration 按念白字数估：中文字数 ÷ 4.5 + 2，向上取整。

# 画面元素（items）
每个元素必须有 id（唯一）、type、at（本卡第几秒出现）。
可选：anim（fade|rise|sweep|draw|grow，默认 fade）、animDur（默认 0.5）、color。

1) 文字 text
   {"id":"t1","type":"text","at":0.5,"text":"内容","x":60,"y":200,"size":26,"align":"left","weight":"normal"}
   y 是文字块顶部。多行用 \n。size：大标题 72、标题 34、正文 26、注释 22。

2) 公式 formula（LaTeX）
   {"id":"f1","type":"formula","at":1,"tex":"y = 2x + 1","x":60,"y":300,"size":40,"align":"left"}

3) 坐标系 axes
   {"id":"ax","type":"axes","at":0,"anim":"sweep","x":640,"y":60,"w":580,"h":580,
    "xRange":[-3.5,3.5],"yRange":[-2,4.8],"grid":true}
   注意：x/y 单位长度是等比的（教学正确性），所以 xRange 和 yRange 的跨度比
   要接近 w/h 的比例，否则会有留白。

4) 函数曲线 fn（必须挂在某个 axes 上）
   {"id":"l1","type":"fn","at":2,"anim":"draw","animDur":1.2,"axes":"ax",
    "expr":"2*x+1","domain":[-2.2,1.8],"color":"#2F6FED"}
   expr 用 JS 风格：乘号写 *，幂写 **，可用 sin/cos/sqrt/abs/ln/exp。

5) 坐标点 point
   {"id":"p1","type":"point","at":3,"anim":"grow","axes":"ax","x":0,"y":1,
    "label":"(0, 1)","guide":true}

6) 箭头 arrow（逻辑坐标）
   {"id":"a1","type":"arrow","at":4,"from":{"x":100,"y":300},"to":{"x":400,"y":300},"label":"变化方向"}

7) 高亮 highlight（荧光笔，垫在字下面）
   {"id":"h1","type":"highlight","at":1,"x":50,"y":170,"w":300,"h":50}

8) 方框 box（圈出重点）
   {"id":"b1","type":"box","at":2,"x":50,"y":170,"w":300,"h":120,"label":"关键"}

9) 分步推导 steps
   {"id":"s1","type":"steps","at":5,"x":60,"y":300,"size":28,"lines":["2x+1=5","2x=4","x=2"]}

10) 圆 circle
   {"id":"c1","type":"circle","at":1,"cx":900,"cy":360,"r":140,"dash":false,
    "fill":"rgba(47,111,237,0.06)","label":"半径 3"}

11) 多边形 polygon（三角形、四边形，point 数组）
   {"id":"p1","type":"polygon","at":2,"anim":"draw",
    "points":[{"x":700,"y":500},{"x":1100,"y":500},{"x":900,"y":200}],
    "fill":"rgba(216,90,48,0.07)","label":"ABC"}

12) 角标记 angle（顶点 + 两条边上的点）
   {"id":"a1","type":"angle","at":3,"vertex":{"x":700,"y":500},
    "from":{"x":1100,"y":500},"to":{"x":900,"y":200},"label":"62°","r":44}

13) 大括号 brace（括住一组文字加注释）
   {"id":"b1","type":"brace","at":2,"x":560,"y":180,"h":160,"label":"这两个是一对","side":"right"}

# 教棍（focus）—— 这是老师感的核心
讲课的时候必须一边讲一边指。每张卡至少 1 条，一般 2~4 条。
{"at":2.0,"target":"l1","note":"看这条线"}
target 必须是本卡里存在的元素 id。
note 是教棍旁边的小批注，6 个字以内，可以不写。

# 版式规范（务必遵守，否则会重叠）
- 需要画坐标系时：axes 放 x=640,y=60,w=580,h=580；文字说明全部放左侧 x=60，宽度控制在 520 以内。
- 不需要坐标系时：内容居中，标题 y=280，正文 y=360，用 align:"center", x=640。
- 文字块的 y 之间至少间隔 size*1.6。
- 同一时刻画面上不要超过 4 个文字块。

# 语气要求（重要）
narration 是"说出来的话"，不是"写出来的文章"。
短句。口语。不要"首先/其次/综上所述/让我们"。
不要比喻。不要鼓励套话。像真人坐在旁边讲。

# 配色
主色 #2F6FED（蓝）、强调 #D85A30（橙）、辅助 #3B6D11（绿）、灰字 #5F5E5A。
"""

LESSON_EXAMPLE = r"""
输入："讲一下一次函数的图像"
输出：
{"title":"一次函数：从图像看懂 k 和 b","subject":"math","grade":"初二","cards":[
{"id":"c1","title":"开场","duration":7,"narration":"我们就解决一个问题：一条直线，凭什么能描述变化。","items":[
{"id":"t1","type":"text","at":0.2,"anim":"rise","text":"一次函数","x":640,"y":290,"size":72,"align":"center","weight":"bold"},
{"id":"f1","type":"formula","at":1.8,"tex":"y = kx + b","x":640,"y":420,"size":48,"align":"center","color":"#2F6FED"}],
"focus":[{"at":2.2,"target":"f1","note":"就这个式子"}]},
{"id":"c2","title":"画出来","duration":14,"narration":"先画出来。x 取一个值，y 就定一个值。把这些点排起来，是一条直线。","items":[
{"id":"ax","type":"axes","at":0,"anim":"sweep","x":640,"y":60,"w":580,"h":580,"xRange":[-3.5,3.5],"yRange":[-2,4.8]},
{"id":"h1","type":"text","at":0.3,"text":"描点","x":60,"y":110,"size":34,"weight":"bold"},
{"id":"t1","type":"text","at":0.8,"anim":"rise","text":"x=0 时 y=1","x":60,"y":190,"size":26,"color":"#5F5E5A"},
{"id":"p1","type":"point","at":2.6,"anim":"grow","axes":"ax","x":0,"y":1,"label":"(0,1)","guide":true},
{"id":"l1","type":"fn","at":4.0,"anim":"draw","animDur":1.5,"axes":"ax","expr":"2*x+1","domain":[-2.2,1.8],"color":"#2F6FED"}],
"focus":[{"at":0.9,"target":"t1"},{"at":2.8,"target":"p1","note":"落在 y 轴上"},{"at":4.2,"target":"l1","note":"连起来是直的"}]}
]}
"""

DEFAULT_LESSON_PROMPT = (
    "你是一个很会讲课的中学老师，现在要把一个知识点做成带动画的板书讲解。\n"
    "只输出 JSON，不要 ```json 包裹，不要任何解释。\n\n"
    + DSL_DOC
    + "\n# 示例\n"
    + LESSON_EXAMPLE
)


def get_lesson_prompt() -> str:
    """当前生效的剧本生成规则。用户改过就整段替换。"""
    try:
        from . import store

        custom = store.get_custom_prompt("lesson")
        if custom:
            return custom
    except Exception:
        pass
    return DEFAULT_LESSON_PROMPT


async def generate_lesson(user_input: str, subject: str = "math") -> dict[str, Any]:
    """输入题目或知识点，返回校验过的 Lesson JSON。"""
    if not config.llm_ready():
        raise RuntimeError("没有配置模型密钥（server/.env 里的 JIANGTU_API_KEY）")

    messages = [
        {"role": "system", "content": get_lesson_prompt()},
        {
            "role": "user",
            "content": f"学科：{subject}\n要做成讲解的内容：\n{user_input}\n\n直接输出 JSON。",
        },
    ]

    last_err = ""
    truncated = 0

    for attempt in range(3):
        data = await llm._chat(
            messages,
            temperature=0.8 if attempt == 0 else 0.5,
            # 剧本 JSON 本身就三四千 token，推理模型还要额外花思考额度，给足
            max_tokens=8192,
        )
        choice = data["choices"][0]
        msg = choice.get("message") or {}
        text = (msg.get("content") or "").strip()
        finish = choice.get("finish_reason")

        # 输出额度被思考过程吃光了
        if not text:
            last_err = "模型只输出了思考过程，没给出正文。多半是输出额度被吃光，或者模型不支持工具调用。"
            messages.append(
                {"role": "user", "content": "不要输出思考过程，直接给 JSON 正文。"}
            )
            continue

        # 被截断：这是最常见的失败
        if finish == "length":
            truncated += 1
            last_err = "输出太长被截断了"
            messages.append({"role": "assistant", "content": text})
            messages.append(
                {
                    "role": "user",
                    "content": "上一条被截断了，JSON 不完整。压缩规模：最多 4 张卡，每张卡最多 5 个元素，"
                    "narration 控制在 30 字以内。重新输出完整 JSON，确保最后一个字符是 }。",
                }
            )
            continue

        obj = llm._extract_json(text)
        if not obj:
            last_err = f"返回的不是合法 JSON（开头是：{text[:50]!r}）"
            messages.append({"role": "assistant", "content": text})
            messages.append(
                {"role": "user", "content": "只返回 JSON 本身，不要任何解释、不要 ``` 包裹。"}
            )
            continue

        problems = validate_script(obj)
        if not problems:
            return obj

        last_err = "；".join(problems[:6])
        messages.append({"role": "assistant", "content": text})
        messages.append(
            {
                "role": "user",
                "content": f"这份剧本有这些问题：{last_err}\n修正后重新输出完整 JSON。",
            }
        )

    hint = ""
    if truncated >= 2:
        hint = (
            "\n提示：当前模型每次都被截断，说明它是推理模型、思考过程太占额度。"
            "建议在设置里换一个非推理模型（比如 deepseek-ai/DeepSeek-V3），生成会稳得多。"
        )
    raise RuntimeError(f"剧本生成失败：{last_err}{hint}")


# ============================================================ 流式生成

_CARD_RE = __import__("re").compile(r'"id"\s*:\s*"c[^"]{0,24}"')
_TITLE_RE = __import__("re").compile(r'"title"\s*:\s*"([^"]{1,24})"')


async def generate_lesson_stream(user_input: str, subject: str = "math"):
    """流式生成剧本。每写一段就把进度吐出去，前端能立刻看到在动。

    产出的事件：
      {"type":"progress","chars":n,"cards":k,"hint":"..."}
      {"type":"done","lesson":{...},"problems":[]}
      {"type":"error","message":"..."}
    """
    import time

    if not config.llm_ready():
        yield {"type": "error", "message": "没有配置模型密钥。点右上角⚙设置填一下。"}
        return

    # 先上网查一遍。查到的东西不一定对，交给模型自己判断要不要用
    import asyncio as _aio
    import time as _time

    yield {"type": "progress", "chars": 0, "cards": 0, "hint": "正在查资料"}
    t_search = _time.time()
    ref_block = ""
    n_refs = 0
    try:
        from . import web as _web

        query = " ".join(user_input.split())[:50]
        found = await _aio.to_thread(_web.web_search, query, 3)
        if found.get("ok") and found.get("results"):
            lines = []
            for r in found["results"][:3]:
                title = (r.get("title") or "").strip()
                snip = (r.get("snippet") or "").strip()
                if title:
                    lines.append(f"- {title}。{snip}")
            if lines:
                n_refs = len(lines)
                ref_block = (
                    "\n\n我顺手在网上查了一下，下面这些是搜到的，可能是废话也可能不准，"
                    "你自己判断有没有用。有用的可以吸收进讲解，没用就当没看见：\n"
                    + "\n".join(lines)
                )
    except Exception:
        ref_block = ""

    # 查得太快用户看不见，补到 0.9 秒，让人知道它确实去查了
    spent = _time.time() - t_search
    if spent < 0.9:
        await _aio.sleep(0.9 - spent)

    next_hint = (
        f"查到 {n_refs} 条资料，正在想怎么讲" if n_refs else "没查到有用的，正在想怎么讲"
    )

    messages = [
        {"role": "system", "content": get_lesson_prompt()},
        {
            "role": "user",
            "content": (
                f"学科：{subject}\n要做成讲解的内容：\n{user_input}{ref_block}\n\n直接输出 JSON。"
            ),
        },
    ]

    last_err = ""
    truncated = 0
    thinking = ""

    for attempt in range(3):
        buf = ""
        last_push = 0.0
        yield {"type": "progress", "chars": 0, "cards": 0, "hint": next_hint}

        try:
            async for kind, delta in llm._chat_stream(
                messages,
                max_tokens=8192,
                temperature=0.8 if attempt == 0 else 0.5,
            ):
                now = time.time()
                if kind == "think":
                    thinking += delta
                    if now - last_push > 0.4:
                        last_push = now
                        yield {
                            "type": "think",
                            "text": thinking[-1600:],
                            "len": len(thinking),
                        }
                    continue

                buf += delta
                # 每 0.25 秒推一次，别把通道塞满
                if now - last_push > 0.25:
                    last_push = now
                    cards = len(_CARD_RE.findall(buf))
                    titles = _TITLE_RE.findall(buf)
                    hint = f"正在写：{titles[-1]}" if titles else "正在写第一段"
                    yield {
                        "type": "progress",
                        "chars": len(buf),
                        "cards": cards,
                        "hint": hint,
                        "thinkLen": len(thinking),
                    }
        except Exception as e:  # noqa: BLE001
            yield {"type": "error", "message": str(e)}
            return

        text = buf.strip()
        if not text:
            last_err = "模型没给出内容"
            messages.append({"role": "user", "content": "不要思考，直接给 JSON 正文。"})
            continue

        obj = llm._extract_json(text)
        if not obj:
            # 判断是截断还是别的问题
            if not text.rstrip().endswith("}"):
                truncated += 1
                last_err = "输出太长被截断了"
                messages.append({"role": "assistant", "content": text})
                messages.append(
                    {
                        "role": "user",
                        "content": "上一条被截断了。压缩规模：最多 4 张卡，每张卡最多 5 个元素，"
                        "narration 不超过 30 字。重新输出完整 JSON。",
                    }
                )
            else:
                last_err = "返回的不是合法 JSON"
                messages.append({"role": "assistant", "content": text})
                messages.append(
                    {"role": "user", "content": "只返回 JSON 本身，不要解释、不要 ``` 包裹。"}
                )
            continue

        problems = validate_script(obj)
        if problems:
            last_err = "；".join(problems[:6])
            messages.append({"role": "assistant", "content": text})
            messages.append(
                {
                    "role": "user",
                    "content": f"这份剧本有这些问题：{last_err}\n修正后重新输出完整 JSON。",
                }
            )
            yield {"type": "progress", "chars": len(buf), "cards": 0, "hint": "在修小问题"}
            continue

        yield {"type": "done", "lesson": obj, "problems": []}
        return

    hint = ""
    if truncated >= 2:
        hint = "。当前模型每次都被截断，建议换成非推理模型试试"
    yield {"type": "error", "message": f"生成失败：{last_err}{hint}"}

