"""课件存储。

生成的课件落到 server/data/lessons/<file_id>.json。
列表接口只返回摘要（不返回 cards），点开才拉全文。
"""

from __future__ import annotations

import json
import os
import re
import time
import uuid
from pathlib import Path
from typing import Any

_home = os.environ.get("JIANGTU_HOME")
DATA_DIR = Path(_home) / "data" if _home else Path(__file__).parent / "data"
LESSON_DIR = DATA_DIR / "lessons"
PROMPT_FILES = {
    "teacher": DATA_DIR / "prompt_teacher.txt",
    "lesson": DATA_DIR / "prompt_lesson.txt",
}
PROGRESS_FILE = DATA_DIR / "progress.json"

LESSON_DIR.mkdir(parents=True, exist_ok=True)


def _write_json(path: Path, data: dict) -> None:
    temp = path.with_suffix("." + uuid.uuid4().hex + ".tmp")
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=1, allow_nan=False), encoding="utf-8")
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _safe_name(s: str) -> str:
    s = re.sub(r"[^0-9a-zA-Z_-]", "", s)[:64]
    return s or uuid.uuid4().hex[:12]


def _summary(lesson: dict[str, Any], file_id: str) -> dict[str, Any]:
    cards = lesson.get("cards") or []
    return {
        "fileId": file_id,
        "id": lesson.get("id"),
        "title": lesson.get("title") or "未命名",
        "grade": lesson.get("grade") or "",
        "subject": lesson.get("subject") or "other",
        "cardCount": len(cards),
        "duration": round(sum(float(c.get("duration") or 0) for c in cards), 1),
        "createdAt": lesson.get("createdAt") or 0,
        "source": lesson.get("source") or "",
    }


def list_lessons() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for f in sorted(LESSON_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            lesson = json.loads(f.read_text(encoding="utf-8"))
            out.append(_summary(lesson, f.stem))
        except Exception:
            continue
    return out


def get_lesson(file_id: str) -> dict[str, Any] | None:
    f = LESSON_DIR / f"{_safe_name(file_id)}.json"
    if not f.exists():
        return None
    try:
        return json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return None


def save_lesson(lesson: dict[str, Any], source: str = "") -> dict[str, Any]:
    now = time.time()
    lesson = dict(lesson)
    lesson.setdefault("createdAt", now)
    lesson["source"] = source
    lesson["savedAt"] = now

    file_id = _safe_name(str(lesson.get("id") or "")) or uuid.uuid4().hex[:12]
    # 同一个 id 覆盖，避免重复堆积
    f = LESSON_DIR / f"{file_id}.json"
    summary = _summary(lesson, file_id)
    _write_json(f, lesson)
    return summary


def delete_lesson(file_id: str) -> bool:
    f = LESSON_DIR / f"{_safe_name(file_id)}.json"
    if not f.exists():
        return False
    f.unlink()
    return True


def rename_lesson(file_id: str, title: str) -> bool:
    f = LESSON_DIR / f"{_safe_name(file_id)}.json"
    if not f.exists():
        return False
    try:
        lesson = json.loads(f.read_text(encoding="utf-8"))
    except Exception:
        return False
    lesson["title"] = title.strip()[:60] or lesson.get("title")
    _write_json(f, lesson)
    return True


# ---------------------------------------------------------------- 自定义提示词
# 空文件 = 用默认。写了内容 = 完整替换默认（不是追加）。

def get_custom_prompt(name: str = "teacher") -> str:
    f = PROMPT_FILES.get(name)
    if not f:
        return ""
    try:
        return f.read_text(encoding="utf-8").strip()
    except Exception:
        return ""


def set_custom_prompt(name: str, text: str) -> None:
    f = PROMPT_FILES.get(name)
    if not f:
        return
    text = (text or "").strip()
    if text:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")
    elif f.exists():
        f.unlink()


def clear_custom_prompt(name: str) -> None:
    f = PROMPT_FILES.get(name)
    if f and f.exists():
        f.unlink()


# ---------------------------------------------------------------- 学情记录

def _load_progress() -> dict:
    try:
        return json.loads(PROGRESS_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {"attempts": []}


def _save_progress(data: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _write_json(PROGRESS_FILE, data)


def add_attempt(rec: dict) -> None:
    data = _load_progress()
    attempts = data.get("attempts") or []
    attempts.append(
        {
            "ts": time.time(),
            "topic": str(rec.get("topic") or "")[:80],
            "question": str(rec.get("question") or "")[:300],
            "userAnswer": str(rec.get("user") or "")[:200],
            "correct": bool(rec.get("correct")),
            "level": int(rec.get("level") or 1),
        }
    )
    # 只留最近 500 条，别无限长
    data["attempts"] = attempts[-500:]
    _save_progress(data)


def progress_stats() -> dict:
    data = _load_progress()
    attempts = data.get("attempts") or []
    total = len(attempts)
    correct = sum(1 for a in attempts if a.get("correct"))

    # 按知识点聚合
    by_topic: dict[str, dict] = {}
    for a in attempts:
        key = (a.get("topic") or "未分类").strip() or "未分类"
        # topic 一般长这样："课件标题 —— 卡片标题"，取 PPT 标题部分做粗分类
        short = key.split("——")[0].strip()[:40] or "未分类"
        item = by_topic.setdefault(short, {"total": 0, "correct": 0})
        item["total"] += 1
        if a.get("correct"):
            item["correct"] += 1

    topics = [
        {
            "topic": k,
            "total": v["total"],
            "correct": v["correct"],
            "rate": round(v["correct"] / v["total"], 2) if v["total"] else 0,
        }
        for k, v in by_topic.items()
    ]
    # 错得最多的排前面
    topics.sort(key=lambda x: (x["rate"], -x["total"]))

    wrong = [a for a in attempts if not a.get("correct")][-12:][::-1]

    return {
        "total": total,
        "correct": correct,
        "rate": round(correct / total, 2) if total else 0,
        "topics": topics[:8],
        "weakTopics": [t["topic"] for t in topics if t["rate"] < 0.6][:5],
        "recentWrong": wrong,
    }


def clear_progress() -> None:
    _save_progress({"attempts": []})
