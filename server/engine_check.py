"""剧本校验器。

AI 输出的 JSON 不能直接信。这里做静态检查：
引用的 id 存在吗、表达式能算吗、元素会不会跑出画布、教棍指得到东西吗。
校验不过就打回去让模型重写，而不是把坏数据塞给学生。
"""

from __future__ import annotations

from typing import Any

VALID_TYPES = {
    "text",
    "formula",
    "axes",
    "fn",
    "point",
    "arrow",
    "highlight",
    "box",
    "image",
    "circle",
    "polygon",
    "angle",
    "brace",
    "steps",
}

VALID_ANIMS = {"fade", "rise", "sweep", "draw", "grow", "none"}

W, H = 1280, 720


def _check_expr(expr: str) -> str | None:
    try:
        from .math_expr import curve

        # Do not require f(1) to exist. A reciprocal curve can have a pole at 1.
        curve(expr)
        return None
    except Exception as ex:  # noqa: BLE001
        return f"表达式 `{expr}` 算不出来（{ex}）"


def validate_script(lesson: dict[str, Any]) -> list[str]:
    """返回问题列表，空列表表示通过。"""
    problems: list[str] = []

    if not isinstance(lesson, dict):
        return ["顶层不是对象"]

    cards = lesson.get("cards")
    if not isinstance(cards, list) or not cards:
        return ["缺少 cards 数组"]

    if len(cards) > 12:
        problems.append(f"卡片太多（{len(cards)} 张），最多 12 张")

    seen_card_ids: set[str] = set()

    for ci, card in enumerate(cards):
        tag = f"第{ci + 1}张卡"
        if not isinstance(card, dict):
            problems.append(f"{tag} 不是对象")
            continue

        cid = card.get("id")
        if not isinstance(cid, str) or not cid:
            problems.append(f"{tag} 缺 id")
        elif cid in seen_card_ids:
            problems.append(f"{tag} 的 id `{cid}` 重复")
        else:
            seen_card_ids.add(cid)

        dur = card.get("duration")
        if not isinstance(dur, (int, float)) or dur <= 0:
            problems.append(f"{tag} duration 不合法")
            dur = 10
        elif dur > 30:
            problems.append(f"{tag} duration {dur}s 太长，会让人等着发困")

        narration = card.get("narration")
        if not isinstance(narration, str) or not narration.strip():
            problems.append(f"{tag} 缺 narration（老师说的话）")
        elif len(narration) > 180:
            problems.append(f"{tag} narration 太长（{len(narration)} 字），一张卡讲不完")

        items = card.get("items")
        if not isinstance(items, list) or not items:
            problems.append(f"{tag} 缺 items")
            continue

        ids: set[str] = set()
        axes_ids: set[str] = set()
        max_at = 0.0

        for it in items:
            if not isinstance(it, dict):
                problems.append(f"{tag} 里有非对象元素")
                continue
            iid = it.get("id")
            if not isinstance(iid, str) or not iid:
                problems.append(f"{tag} 有元素缺 id")
                continue
            if iid in ids:
                problems.append(f"{tag} 元素 id `{iid}` 重复")
            ids.add(iid)

            t = it.get("type")
            if not isinstance(t, str) or t not in VALID_TYPES:
                problems.append(f"{tag} 元素 `{iid}` 的 type `{t}` 不认识")
                continue
            if t == "axes":
                axes_ids.add(iid)
                for key in ("xRange", "yRange"):
                    bounds = it.get(key)
                    if (not isinstance(bounds, list) or len(bounds) != 2 or
                            not all(type(v) in (float, int) and abs(v) <= 1e7 for v in bounds) or
                            bounds[1] - bounds[0] < 1e-7):
                        problems.append(f"{tag} 坐标轴 {key} 的范围无效")

            at = it.get("at", 0)
            if not isinstance(at, (int, float)) or at < 0:
                problems.append(f"{tag} 元素 `{iid}` 的 at 不合法")
            else:
                max_at = max(max_at, float(at))

            anim = it.get("anim")
            if anim is not None and anim not in VALID_ANIMS:
                problems.append(f"{tag} 元素 `{iid}` 的 anim `{anim}` 不认识")

            if t == "text" and not it.get("text"):
                problems.append(f"{tag} 文字元素 `{iid}` 内容为空")
            if t == "formula" and not it.get("tex"):
                problems.append(f"{tag} 公式元素 `{iid}` 缺 tex")
            if t == "steps" and not it.get("lines"):
                problems.append(f"{tag} 分步元素 `{iid}` 缺 lines")

        # 跨元素引用
        for it in items:
            if not isinstance(it, dict):
                continue
            t = it.get("type")
            iid = it.get("id")
            if t in ("fn", "point"):
                ax = it.get("axes")
                if not isinstance(ax, str) or ax not in axes_ids:
                    problems.append(f"{tag} 元素 `{iid}` 挂的坐标系 `{ax}` 不存在")
                if t == "fn":
                    err = _check_expr(str(it.get("expr", "")))
                    if err:
                        problems.append(f"{tag} {err}")

            # 出界检查（只查绝对坐标的）
            if t in ("text", "highlight", "box", "image", "formula"):
                x = it.get("x", 0)
                y = it.get("y", 0)
                if isinstance(x, (int, float)) and (x < -50 or x > W + 50):
                    problems.append(f"{tag} 元素 `{iid}` 的 x={x} 跑到画布外了")
                if isinstance(y, (int, float)) and (y < -50 or y > H + 50):
                    problems.append(f"{tag} 元素 `{iid}` 的 y={y} 跑到画布外了")

        # 教棍
        focus = card.get("focus") or []
        if not isinstance(focus, list):
            problems.append(f"{tag} 的 focus 不是数组")
            focus = []
        if items and not focus:
            problems.append(f"{tag} 没有教棍指令，讲课会觉得注意力没人引导")
        for f in focus:
            if not isinstance(f, dict):
                problems.append(f"{tag} 有非法 focus 项")
                continue
            tgt = f.get("target")
            if not isinstance(tgt, str) or tgt not in ids:
                problems.append(f"{tag} 教棍指向了不存在的元素 `{tgt}`")
            fa = f.get("at", 0)
            if isinstance(fa, (int, float)) and fa > dur + 0.5:
                problems.append(f"{tag} 教棍出现时间 {fa}s 超出本卡时长 {dur}s")

        if max_at > dur + 0.5:
            problems.append(f"{tag} 有元素在 {max_at}s 才出现，但整卡只有 {dur}s")

        if not isinstance(card.get("title"), str) or not card.get("title"):
            problems.append(f"{tag} 缺 title")

    if not isinstance(lesson.get("title"), str) or not lesson.get("title"):
        problems.append("缺课件标题")

    return problems
