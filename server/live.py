"""低延迟板书。模型按行给出教学内容，本地模板决定排版、动画和教鞭时间。"""

from __future__ import annotations

import asyncio
import json
import math
import re
from typing import Any

from . import config, llm
from .engine_check import validate_script

PROMPT = r"""你是耐心的中文家教。只输出 3 至 5 行独立 JSON，每行一段课，不用数组、Markdown 或空场白。
第一段直接用具体例子点出关键问题。接着每段只推进一个推理，解释为什么能这样做。最后代回验算、检查易错点或给一个能自测的小变式及答案。信息不足先说明条件，不编数据。
格式 {"lesson":"课名，仅首行","title":"本步标题","say":"口语讲解，25到65字","lines":["短句","$2x+1=5$","$x=2$"]}
每段给1到4行短板书，每行中文不超过18字。整行公式用 $ 包住，LaTeX 反斜杠在 JSON 中双写。旁白按板书顺序讲，不念代码。
有助理解时可加一个图，无需坐标排版。图文对应，确保数值准确。可选图的格式如下：
函数 {"graph":{"expr":"2*x+1","x":[-3,3],"y":[-5,7],"points":[[0,1],[1,3]]}}，表达式用 x、数字、+ - * / ^、括号、sin cos sqrt abs ln exp。
直角三角形 {"triangle":[3,4]}，两数为直角边，斜边由程序计算。
分数或比例 {"fraction":[3,5]}，表示涂满5份中的3份。
只在最后一段加 "last":true。每段写完马上换行。"""


def _text(value: Any, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("板书文字为空或过长")
    return value.strip()


def _pair(value: Any) -> tuple[float, float]:
    if not isinstance(value, list) or len(value) != 2 or not all(
        type(n) in (float, int) and math.isfinite(n) and abs(n) <= 10000 for n in value
    ):
        raise ValueError("图形需要两个有限数值")
    return value[0], value[1]


def _illustration(scene: dict, when: float) -> list[dict]:
    if "fraction" in scene:
        a, b = _pair(scene["fraction"])
        if type(a) is not int or type(b) is not int or not 0 <= a <= b <= 20 or b == 0:
            raise ValueError("分数示意图需要 0 ≤ 分子 ≤ 分母 ≤ 20")
        width = 488 / b
        return [
            {"type": "polygon", "points": [{"x": x, "y": y} for x, y in (
                (left, 270), (left + width - 4, 270), (left + width - 4, 415), (left, 415)
            )], "fill": "#B6D1FF" if i < a else "#F1F1F1",
             "color": "#2F6FED" if i < a else "#AAA9A6", "anim": "grow",
             "at": when + i * min(0.16, 1.8 / b)}
            for i in range(b) for left in [698 + i * width]
        ] + ([{"type": "formula", "x": 942, "y": 520, "size": 37, "align": "center",
              "tex": rf"\frac{{{a}}}{{{b}}}", "at": when + 2}] if a else [])
    if "triangle" in scene:
        a, b = _pair(scene["triangle"])
        if min(a, b) <= 0 or max(a, b) > min(a, b) * 10:
            raise ValueError("三角形边长不适合演示")
        scale = min(405 / a, 340 / b)
        w, h = a * scale, b * scale
        x, y = 936 - w / 2, 375 + h / 2
        origin, right, top = {"x": x, "y": y}, {"x": x+w, "y": y}, {"x": x, "y": y-h}
        c = math.hypot(a, b)
        label = f"{c:.4g}" if float(f"{c:.4g}") == c else f"≈ {c:.4g}"
        return [
            {"type": "polygon", "points": [origin, right, top], "fill": "#E5EEFF", "anim": "draw", "at": when},
            {"type": "angle", "vertex": origin, "from": right, "to": top, "r": 18, "right": True, "at": when+0.5},
            *[{"type": "text", "x": px, "y": py, "size": 27, "align": "center",
               "text": text, "color": "#2F6FED", "at": when+1+index*0.45}
              for index, (px, py, text) in enumerate([
                  (936, y+43, str(a)), (x-42, 385, str(b)), (994, 339, label)
              ])],
        ]
    if "graph" in scene:
        g = scene["graph"]
        if not isinstance(g, dict):
            raise ValueError("函数图格式错误")
        expr = _text(g.get("expr"), 100).replace("**", "^")
        if not re.fullmatch(r"(?:[x0-9.+*/^()\s-]|sin|cos|sqrt|abs|ln|exp)+", expr):
            raise ValueError("函数表达式不受支持")
        xr, yr = _pair(g.get("x", [-5, 5])), _pair(g.get("y", [-5, 5]))
        if min(xr[1] - xr[0], yr[1] - yr[0]) < 0.001:
            raise ValueError("坐标轴范围不合法")
        items = [
            {"type": "axes", "id": "axes", "at": 0.45, "anim": "sweep", "x": 695, "y": 119,
             "w": 495, "h": 495, "xRange": list(xr), "yRange": list(yr)},
            {"type": "fn", "axes": "axes", "expr": expr, "at": when, "anim": "draw", "animDur": 1.5},
        ]
        from .math_expr import curve, curve_y
        parsed = curve(expr)
        for i, coord in enumerate(g.get("points", [])[:3]):
            px, py = _pair(coord)
            y = curve_y(parsed, px)
            if (y is not None and math.isclose(y, py, abs_tol=1e-6)
                    and xr[0] <= px <= xr[1] and yr[0] <= py <= yr[1]):
                items.append({"type": "point", "axes": "axes", "x": px, "y": py,
                              "label": f"({px}, {py})", "guide": True, "anim": "grow", "at": when+1.6+i*0.4})
        return items
    return []


def make_card(scene: dict, number: int) -> dict:
    title = _text(scene.get("title"), 36)
    narration = _text(scene.get("say"), 110)
    rows = scene.get("lines")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 4:
        raise ValueError("每段需要 1 至 4 行板书")
    duration = max(8, math.ceil(len(narration) / 4.5) + 2)
    # A bad optional diagram should not discard a valid explanation.
    try:
        drawing = _illustration(scene, 1.8)
    except (ValueError, TypeError, ArithmeticError, KeyError, SyntaxError):
        drawing = []
    x = 340 if drawing else 640
    items = [{"id": "title", "type": "text", "x": x, "y": 116, "align": "center",
              "weight": "bold", "size": min(42, (545 if drawing else 880) // len(title)),
              "text": title, "at": 0, "anim": "rise"}]
    focus = []
    for i, line in enumerate(rows):
        value = _text(line, 110)
        formula = value.startswith("$") and value.endswith("$") and len(value) > 2
        content = value.strip("$").strip() if formula else value
        at = round(0.6 + i * (duration - 2) / len(rows), 2)
        units = sum(1 if ord(ch) > 255 else 0.57 for ch in re.sub(r"\\[a-zA-Z]+", "x", content))
        size = min(42 if formula else 34, int((510 if drawing else 840) / max(units, 1)))
        if size < 19:
            raise ValueError("单行板书过长，请拆成短句")
        item = {"id": f"line{i}", "x": x, "y": 382 + (i-(len(rows)-1)/2)*112,
                "align": "center", "size": size, "at": at, "anim": "rise",
                "color": "#2F6FED" if i == len(rows)-1 else "#1F1E1D"}
        item.update({"type": "formula", "tex": content} if formula else {"type": "text", "text": content})
        items.append(item)
        focus.append({"at": at + 0.4, "target": item["id"]})
    for i, item in enumerate(drawing):
        item.setdefault("id", f"visual{i}")
        items.append(item)
    if drawing:
        target = drawing[1] if "graph" in scene and drawing[0]["type"] == "axes" else drawing[0]
        focus.append({"at": 2.6, "target": target["id"]})
        focus.sort(key=lambda cue: cue["at"])
    return {"id": f"c{number}", "title": title, "duration": duration,
            "narration": narration, "items": items, "focus": focus}


async def references(topic: str) -> str:
    from .web import web_search

    try:
        result = await asyncio.wait_for(asyncio.to_thread(web_search, " ".join(topic.split())[:50], 3), 5)
        snippets = [str(r.get("snippet", ""))[:180] for r in result.get("results", [])[:3]]
        return "\n可选参考资料，仅供核实事实：\n" + "\n".join(snippets)
    except Exception:
        return ""


def local_lesson(topic: str) -> list[dict] | None:
    """Only take over well-defined questions. Leave prose questions to the model."""
    raw = re.sub(r"\s+", "", topic).lower().translate(str.maketrans("−×＝＋－", "-*=+-"))
    fraction = re.fullmatch(r"(?:讲解|讲一下|画出|什么是)?(\d{1,2})/(\d{1,2})[？?]?", raw)
    if fraction:
        a, b = map(int, fraction.groups())
        if not 0 < a < b <= 20:
            return None
        return [
            {"lesson": f"看懂分数 {a}/{b}", "title": "先看分母",
             "say": f"把这个长方形看作一个整体。把它平均分成 {b} 份，每一份都一样大，这就是分母 {b} 的意思。",
             "lines": [f"平均分成 {b} 份", "每一份都要一样大"], "fraction": [0, b]},
            {"title": "再看分子",
             "say": f"现在从左往右数，涂上 {a} 份。分母仍然是 {b}，分子告诉我们取了几份。",
             "lines": [f"从中取出 {a} 份", f"$\\frac{{{a}}}{{{b}}}$"], "fraction": [a, b]},
            {"title": "还剩多少没有涂色？",
             "say": f"先试着自己数一数。总共 {b} 份，去掉涂色的 {a} 份，剩下 {b-a} 份。合在一起刚好是一个整体。",
             "lines": [f"${b}-{a}={b-a}$", f"还有 {b-a} 份", f"$\\frac{{{a}}}{{{b}}}+\\frac{{{b-a}}}{{{b}}}=1$"],
             "fraction": [a, b]},
        ]
    line = re.fullmatch(r"(?:画出|讲解|讲一下|画)?(?:一次函数)?y=([+-]?(?:\d\*?)?)x([+-]\d)?(?:的图像)?[？?]?", raw)
    if line:
        coeff, offset = line.groups()
        coeff = coeff.rstrip("*")
        a = int(coeff + "1" if coeff in ("", "-", "+") else coeff)
        b = int(offset or 0)
        if not a or max(abs(b), abs(b + 2*a), abs(a)) > 6:
            return None
        expr = f"{a}*x{b:+d}"
        eq = "y=" + {1: "x", -1: "-x"}.get(a, f"{a}x") + (f"{b:+d}" if b else "")
        direction = "上" if a > 0 else "下"

        def graph(stop):
            return {"expr": expr, "x": [-3, 5], "y": [-7, 7],
                    "points": [[i, i*a+b] for i in range(stop+1)]}

        return [
            {"lesson": f"一次函数 {eq}", "title": "直线在哪里穿过纵轴？",
             "say": f"纵轴上的点，横坐标都是零。把零代进式子，含 x 的项就变成零，所以直线在 {b} 这个位置穿过纵轴。",
             "lines": [f"${eq}$", "$x=0$", f"$y={b}$"], "graph": graph(0)},
            {"title": "向右走一格",
             "say": f"现在让 x 从零变成一。纵坐标从 {b} 变成 {a+b}。每向右走一格，就向{direction}走 {abs(a)} 格，这个变化由斜率决定。",
             "lines": [f"$(0,{b})$", f"$(1,{a+b})$", f"斜率是 {a}"], "graph": graph(1)},
            {"title": "再走一格试试",
             "say": f"你先猜一猜，横坐标等于二时，纵坐标是多少？再向{direction}走 {abs(a)} 格，得到 {2*a+b}。把二代回原式，结果相同。",
             "lines": ["$x=2$", f"$y={a}\\times 2{b:+d}$", f"$y={2*a+b}$"], "graph": graph(2)},
        ]
    return linear_equation(topic)


def linear_equation(topic: str) -> list[dict] | None:
    """只处理完整匹配的整数系数 ax+b=c。用有理数精确验算，不请求模型。"""
    from fractions import Fraction

    raw = re.sub(r"\s+", "", topic).lower().translate(str.maketrans("−×＝＋－", "-*=+-"))
    match = re.fullmatch(r"(?:请)?(?:解方程|解|讲解|讲一下)?[：:]?([+-]?(?:\d{1,3}\*?)?)x([+-]\d{1,4})?=([+-]?\d{1,4})[。？?]?", raw)
    if not match:
        return None
    coeff, offset, right = match.groups()
    coeff = coeff.rstrip("*")
    a = int(coeff + "1" if coeff in ("", "-", "+") else coeff)
    b, c = int(offset or 0), int(right)
    if not a:
        return None
    root = Fraction(c - b, a)
    if a * root + b != c:
        return None
    ax = {1: "x", -1: "-x"}.get(a, f"{a}x")
    eq = f"{ax}{b:+d}={c}" if b else f"{ax}={c}"
    move = f"两边同时{'减去' if b > 0 else '加上'} {abs(b)}" if b else "已经没有常数项"
    divisor = f"({a})" if a < 0 else str(a)
    answer = str(root) if root.denominator == 1 else (
        ("-" if root < 0 else "") + rf"\frac{{{abs(root.numerator)}}}{{{root.denominator}}}"
    )
    operation = f"{ax}{b:+d}{-b:+d}={c}{-b:+d}" if b else ax + "=" + str(c)
    working = [f"${eq}$", move, f"${operation}$", f"${ax}={c-b}$"] if b else [f"${eq}$", "先看 x 前的系数", f"系数是 {a}"]
    return [
        {"lesson": f"解方程 {eq}", "title": "先把含 x 的项单独留下",
         "say": f"要找到未知数，先把含它的项单独留下。{move}。等式两边做同样的运算，左右仍然相等。",
         "lines": working},
        {"title": "让 x 的系数变成 1",
         "say": f"现在未知数前面的系数是 {a}。两边都除以这个非零的数，就能得到未知数的值。",
         "lines": [f"${ax}={c-b}$", f"$x={c-b}\\div {divisor}$", f"$x={answer}$"]},
        {"title": "把答案代回原式",
         "say": f"把求出的值放回原式，左边算出来是 {c}，和右边相同。你能说说为什么每一步都要同时改变两边吗？",
         "lines": [f"${eq}$", f"${a}\\times({answer})" + (f"{b:+d}" if b else "") + f"={c}$", f"$x={answer}$"]},
    ]


async def stream_lesson(topic: str, subject: str, search: bool = False):
    """Emit immutable, validated cards. Never resample a prefix already shown to a student."""
    local = local_lesson(topic) if subject == "math" and not search else None
    if local:
        lesson = {"title": local[0]["lesson"], "subject": subject, "cards": [], "local": True}
        for index, scene in enumerate(local):
            card = await asyncio.to_thread(make_card, scene, index + 1)
            errors = await asyncio.to_thread(validate_script, {"title": lesson["title"], "cards": [card]})
            if errors:
                raise ValueError(errors[0])
            lesson["cards"].append(card)
            yield {"type": "card", "index": index, "title": lesson["title"], "card": card, "local": True}
        yield {"type": "done", "lesson": lesson, "problems": []}
        return
    if not config.llm_ready():
        yield {"type": "error", "message": "请先在右上角设置中接入模型，或输入 2x+1=5 体验本地讲解。"}
        return
    if search:
        yield {"type": "progress", "hint": "正在查资料"}
    context = await references(topic) if search else ""
    yield {"type": "progress", "hint": "正在准备第一段"}
    messages = [{"role": "system", "content": PROMPT},
                {"role": "user", "content": topic + context}]
    lesson = {"title": topic[:36], "subject": subject, "cards": []}
    buf = ""
    done = False
    wrapped = False
    async for kind, delta in llm._chat_stream(messages, temperature=0.4, max_tokens=2600):
        if kind != "text":
            continue
        buf += delta
        if len(buf) > 32000:
            raise ValueError("本段内容过长")
        while not done:
            buf = buf.lstrip()
            if not wrapped and len(lesson["cards"]) == 0 and buf.startswith("["):
                wrapped = True
                buf = buf[1:]
                continue
            if wrapped and buf.startswith(","):
                buf = buf[1:]
                continue
            if wrapped and buf.startswith("]") and lesson["cards"]:
                done = True
                break
            if buf.startswith("```"):
                if "\n" not in buf:
                    break
                buf = buf.split("\n", 1)[1]
                continue
            if not buf:
                break
            try:
                scene, end = json.JSONDecoder().raw_decode(buf)
            except json.JSONDecodeError:
                break  # Includes a JSON string or escape split between SSE chunks.
            buf = buf[end:]
            if not isinstance(scene, dict):
                raise ValueError("没有收到有效的板书段落")
            number = len(lesson["cards"]) + 1
            if number > 5:
                raise ValueError("已达到五段限制")
            if number == 1:
                lesson["title"] = _text(scene.get("lesson") or scene.get("title"), 60)
            card = await asyncio.to_thread(make_card, scene, number)
            problems = await asyncio.to_thread(validate_script, {"title": lesson["title"], "cards": [card]})
            if problems:
                raise ValueError("；".join(problems[:2]))
            lesson["cards"].append(card)
            yield {"type": "card", "index": number-1, "title": lesson["title"], "card": card}
            done = scene.get("last") is True
            if not done and number >= 5 and not wrapped:
                raise ValueError("模型未在五段内结束")
        if done:
            break
    if not done:
        raise ValueError("没有收到完整结尾，请缩小问题范围或重新生成")
    yield {"type": "done", "lesson": lesson, "problems": []}
