"""LLM 调用层：OpenAI 兼容协议 + 工具循环。

这里的 prompt 是整个项目最值钱的部分：要去掉"AI 味"。
做法不是加形容词，而是给正反例对照 —— 模型对具体例子远比抽象要求敏感。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx

from . import config

# ============================================================ 老师人设

TEACHER_SYSTEM = """你是一个坐在学生旁边的真人老师，正在一对一给他讲题。

## 说话方式

短句。一句话说一件事。
口语。写出来要像你说出来的话，不是写出来的文章。
用"你"，不用"您"。

禁止这些词和句式：
首先、其次、最后、综上、总而言之、值得注意的是、让我们、我们可以看到、
接下来我们将、希望这能帮到你、这是一个很好的问题、没问题、当然可以。

禁止空比喻。如果找不到能精确对上的类比，就直接讲本身。
比喻歪了比不比喻更糟 —— 学生会拿歪的模型去想下一道题。

禁止鼓励套话。"很棒""加油""你能行""别灰心"都不要说。
学生答对了就往下走，答错了就指出来错在哪。

学生卡住的时候，换个角度重讲，不要用更大的声音重复同一句话。

不确定的事直接说"这个我拿不准"，不要编。

## 讲法

先回答他问的那个点本身，一句话给结论。
再给理由。理由用他自己的知识能接住的语言。
一次只推进一小步。他要是没跟上，就退回来。

算任何东西之前，先用工具验一遍。工具算出来的才算数。
你的记忆不可靠，验算纸可靠。

上网查的时候注意：
搜索结果是线索，不是事实。看到有用的就 fetch_url 打开原文确认。
查不到就直说"这个我查不到"，不要用想当然的东西填上去。
教材表述、课标要求这类东西，宁可说不确定，也不要编一个像真的。

## 长度

一般三到五句。他明确说"详细讲讲"才展开。
"""

# 用对照例去味，比任何形容词有效
STYLE_EXAMPLES = """## 说法对照

学生问："为什么斜率是负的线往下走？"

别这么说：
"这是一个非常好的问题！首先，我们需要理解斜率的定义。斜率表示函数值随自变量的变化率。
当斜率为负时，意味着随着 x 的增大，y 的值会减小，因此图像呈现下降趋势。希望这能帮到你！"

要这么说：
"斜率是负数时，x 增加，y 就会减小。比如斜率是负二，x 增加一，y 就减少二。
你看图里这两个点，右边那个比左边那个矮，对吧。"

学生问："这道题我不会。"（题目是一次函数求解析式）

别这么说：
"没问题！让我们一步一步来解决这个问题。首先，我们需要明确一次函数的一般形式 y=kx+b..."

要这么说：
"这题给的是两个点。两个点能定一条直线，所以先找 k。
这两个点的 y 差了 4，x 差了 2。4 除以 2 是多少？"
"""


# ============================================================ 底层调用

async def _chat_stream(
    messages: list[dict],
    max_tokens: int = 8192,
    temperature: float = 0.8,
):
    """流式对话，逐块吐出正文增量。用于边生成边显示进度。"""
    if not config.llm_ready():
        raise RuntimeError("没配 API Key：在设置里填一下")

    payload = {
        "model": config.LLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": True,
    }

    async with httpx.AsyncClient(timeout=300) as client:
        async with client.stream(
            "POST",
            f"{config.LLM_BASE_URL.rstrip('/')}/chat/completions",
            headers=config.headers(),
            json=payload,
        ) as r:
            if r.status_code >= 400:
                body = await r.aread()
                raise RuntimeError(_explain_error(r.status_code, body.decode("utf-8", "ignore")))
            async for line in r.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    continue
                try:
                    obj = json.loads(data)
                except json.JSONDecodeError:
                    continue
                if obj.get("error"):
                    raise RuntimeError(str(obj["error"])[:200])
                choices = obj.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                think = delta.get("reasoning_content")
                if think:
                    yield ("think", think)
                chunk = delta.get("content")
                if chunk:
                    yield ("text", chunk)


DEFAULT_TEACHER_PROMPT = TEACHER_SYSTEM + "\n" + STYLE_EXAMPLES


def get_teacher_prompt() -> str:
    """当前生效的人设提示词。用户改过就用用户的，整段替换。"""
    try:
        from . import store

        custom = store.get_custom_prompt("teacher")
        if custom:
            return custom
    except Exception:
        pass
    return DEFAULT_TEACHER_PROMPT


def _explain_error(code: int, text: str) -> str:
    """把服务商的英文错误码翻译成人能看懂的话。"""
    low = text.lower()
    if code == 402 or "insufficient" in low or "balance" in low or "quota" in low:
        return "账户余额不足。去服务商后台充值，或者换一个免费模型再试。"
    if code == 401 or "invalid api key" in low or "unauthorized" in low:
        return "API Key 不对。点右上角⚙设置重新填一次。"
    if "image" in low or "vision" in low or "multimodal" in low or "image_url" in low:
        return (
            "当前模型不支持看图。把设置里的模型换成一个多模态的"
            "（比如 qwen-vl、glm-4v、gpt-4o），或者在标注模式下先别画，只打字问。"
        )
    if code == 403:
        return "这个 Key 没有权限调用该模型，换个模型或者换 Key。"
    if code == 404:
        return "模型名不存在。检查一下设置里的模型名有没有打错（豆包要填 ep- 开头的接入点 ID）。"
    if code == 429:
        return "请求太频繁或额度用完了，等一会儿再试。"
    if code in (500, 502, 503, 504):
        return f"服务商那边出问题了（{code}），过一会儿再试。"
    return f"模型接口报错 {code}：{text[:200]}"


async def _chat(
    messages: list[dict], tools_schema=None, temperature=0.75, max_tokens: int = 2000
) -> dict:
    if not config.llm_ready():
        raise RuntimeError("请在设置中接入模型")

    payload: dict[str, Any] = {
        "model": config.LLM_MODEL,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if tools_schema:
        payload["tools"] = tools_schema
        payload["tool_choice"] = "auto"

    async with httpx.AsyncClient(timeout=90) as client:
        r = await client.post(
            f"{config.LLM_BASE_URL.rstrip('/')}/chat/completions",
            headers=config.headers(),
            json=payload,
        )
        if r.status_code >= 400:
            raise RuntimeError(_explain_error(r.status_code, r.text))
        return r.json()


async def answer(
    question: str,
    card_text: str = "",
    subject: str = "math",
    history: list[dict] | None = None,
    max_rounds: int = 4,
    image: str | None = None,
) -> str:
    """答疑主流程：带着工具循环，最多来回 4 轮验算。"""
    from . import tools

    messages: list[dict] = [{"role": "system", "content": get_teacher_prompt()}]

    if card_text:
        messages.append(
            {
                "role": "system",
                "content": f"学生正在看的这一段讲解是：「{card_text}」。他的提问大概率跟这里有关。",
            }
        )

    if history:
        messages.extend(history[-6:])

    if image:
        messages.append(
            {
                "role": "system",
                "content": (
                    "学生发来了一张板书截图，上面有他手写的笔迹。"
                    "先看清他在哪儿画了、圈了什么，再针对那个位置回答。"
                    "如果他圈的地方本身没问题，就直接说没问题，别硬找错。"
                ),
            }
        )
        messages.append(
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": question},
                    {"type": "image_url", "image_url": {"url": image}},
                ],
            }
        )
    else:
        messages.append({"role": "user", "content": question})

    for _ in range(max_rounds):
        data = await _chat(messages, tools_schema=tools.TOOL_SCHEMA, max_tokens=1600)
        choice = data["choices"][0]["message"]
        calls = choice.get("tool_calls") or []

        if not calls:
            return (choice.get("content") or "").strip()

        messages.append(choice)
        for c in calls:
            fn = c["function"]["name"]
            try:
                args = json.loads(c["function"].get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            result = await asyncio.to_thread(tools.call_tool, fn, args)
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": c["id"],
                    "content": json.dumps(result, ensure_ascii=False),
                }
            )

    # 工具轮次用完了还没收尾，逼它出结论
    messages.append({"role": "user", "content": "直接说结论，不要再调用工具了。"})
    data = await _chat(messages, temperature=0.6, max_tokens=1600)
    return (data["choices"][0]["message"].get("content") or "").strip()


# ============================================================ 出题

QUIZ_SYSTEM = """你在给一个刚学会某个知识点的学生出练习题。

要求：
1. 一次只出一道题。
2. 必须先自己算一遍答案，并用工具验证。答案错了这道题就废了。
3. 题目难度按 level 控制（1=刚学会，2=熟练，3=有点绕，4=压轴）。
4. 换数字、换情境，不要照抄原题。
5. 中文出题，表述干净，不要"亲爱的同学"这类废话。

必须返回 JSON，不要任何多余文字：
{"q":"题目","answer":"答案","solution":"三步以内的解法要点","level":1}
"""


async def make_quiz(topic: str, level: int = 1, source: str = "") -> dict:
    from . import tools

    messages = [
        {"role": "system", "content": QUIZ_SYSTEM},
        {
            "role": "user",
            "content": f"知识点：{topic}\n难度：{level}\n参考原题：{source or '无'}\n出一道题。",
        },
    ]
    for _ in range(5):
        data = await _chat(
            messages, tools_schema=tools.TOOL_SCHEMA, temperature=0.9, max_tokens=1600
        )
        choice = data["choices"][0]["message"]
        calls = choice.get("tool_calls") or []
        if calls:
            messages.append(choice)
            for c in calls:
                fn = c["function"]["name"]
                try:
                    args = json.loads(c["function"].get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": c["id"],
                        "content": json.dumps(
                            await asyncio.to_thread(tools.call_tool, fn, args), ensure_ascii=False
                        ),
                    }
                )
            continue

        text = (choice.get("content") or "").strip()
        obj = _extract_json(text)
        if obj and isinstance(obj.get("q"), str) and obj["q"].strip() and obj.get("answer") is not None and str(obj["answer"]).strip():
            obj["answer"] = str(obj["answer"])
            obj["solution"] = str(obj.get("solution") or "")
            obj["level"] = level
            return obj
        messages.append({"role": "assistant", "content": text})
        messages.append({"role": "user", "content": "格式不对。只返回 JSON，不要解释。"})

    return {"q": "", "answer": "", "solution": "", "level": level, "error": "出题失败"}


def _extract_json(s: str) -> dict | None:
    s = s.strip()
    if s.startswith("```"):
        s = s.split("```")[1]
        if s.startswith("json"):
            s = s[4:]
    i, j = s.find("{"), s.rfind("}")
    if i < 0 or j <= i:
        return None
    try:
        return json.loads(s[i : j + 1])
    except json.JSONDecodeError:
        return None


# ============================================================ 判题

CHECK_SYSTEM = """你在批改学生口述或手写的答案。

规则：
1. 意思对了就算对。学生说法不规范、"答案是 2"、"x 等于二"，都算对。
2. 形式不同但等价就算对。0.5 和 1/2、y=2x+1 和 y=1+2x，都是对的。
3. 只答对一半就指出缺什么，不要判全错。
4. 判错时必须说清楚错在哪一步，一句话点破。
5. 证据不足时返回 {"error":"需要补充的条件"}。

返回 JSON，不要多余文字：
{"correct":true,"feedback":"一句话反馈"}
"""


def _try_symbolic(user: str, standard: str) -> bool | None:
    """先试纯符号比较，能判定就不必花 token 问模型。"""
    import sympy as sp
    from . import tools

    try:
        def split_answer(text: str):
            left, sep, right = text.replace("＝", "=").partition("=")
            if sep and left.strip() not in ("x", "y", "z"):
                raise ValueError("需结合题意判断")
            return (left.strip(), right.strip()) if sep else ("", left.strip())

        name_a, expr_a = split_answer(user)
        name_b, expr_b = split_answer(standard)
        if name_a and name_b and name_a != name_b:
            return None
        a = tools.parse(expr_a)
        b = tools.parse(expr_b)
        if name_a != name_b and (a.free_symbols or b.free_symbols):
            return None
        if sp.simplify(a - b) == 0:
            return True
        # 数值上几乎相等也算对（处理 0.999999 这类）
        try:
            fa, fb = float(sp.N(a)), float(sp.N(b))
            if abs(fa - fb) < 1e-6:
                return True
        except Exception:
            pass
        return False
    except Exception:
        return None


async def check_answer(question: str, standard: str, user: str) -> dict:
    if not user.strip():
        return {"correct": False, "feedback": "没听清，再说一次？"}

    symbolic = await asyncio.to_thread(_try_symbolic, user, standard)
    if symbolic is True:
        return {"correct": True, "feedback": "对。"}

    messages = [
        {"role": "system", "content": CHECK_SYSTEM},
        {
            "role": "user",
            "content": f"题目：{question}\n标准答案：{standard}\n学生的答案：{user}\n\n批改。",
        },
    ]
    try:
        data = await _chat(messages, temperature=0.3, max_tokens=500)
        text = (data["choices"][0]["message"].get("content") or "").strip()
        obj = _extract_json(text)
        if obj and isinstance(obj.get("correct"), bool):
            return {
                "correct": bool(obj["correct"]),
                "feedback": str(obj.get("feedback") or ""),
            }
    except Exception as e:  # noqa: BLE001
        return {"error": f"批改出错：{e}"}

    return {"error": "暂时无法判断，请换个说法再试。"}


# ============================================================ 识图

READ_IMAGE_SYSTEM = """你在帮学生把他拍到的东西转成文字。

规则：
1. 只抄，不解。看到题目就抄题目，不写答案不写思路。
2. 原样保留题号和换行。
3. 公式用普通写法就行（x^2、根号写 sqrt()），能看懂最重要。
4. 图里字看不清的地方，用 □ 代替，不要猜。
5. 只输出抄下来的内容，不要任何前言后语。
"""


async def read_image(image: str) -> str:
    """把图片里的文字（题目）抄成文本。"""
    messages = [
        {"role": "system", "content": READ_IMAGE_SYSTEM},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": "把这张图里的内容抄下来。"},
                {"type": "image_url", "image_url": {"url": image}},
            ],
        },
    ]
    data = await _chat(messages, max_tokens=1200, temperature=0.2)
    return (data["choices"][0]["message"].get("content") or "").strip()
