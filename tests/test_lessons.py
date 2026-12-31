"""No provider, microphone, search or real learner data required."""
import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, AsyncMock

import httpx
from dotenv import dotenv_values

from server import config, live, llm, tools, store, main
from server.engine_check import validate_script


class BoardTests(unittest.TestCase):
    def test_equations(self):
        for question, answer in [
            ("2x+1=5", "2"), ("-3x+4=10", "-2"), ("解方程：-x−3＝4", "-7"),
            ("3x=1", r"\frac{1}{3}"), ("2*x=0", "0"),
        ]:
            with self.subTest(question=question):
                rows = live.linear_equation(question)
                self.assertEqual(rows[1]["lines"][-1], f"$x={answer}$")
        for unsupported in ("0x=1", "x^2=9", "2x+3=10，求两倍的x", "1/0"):
            self.assertIsNone(live.local_lesson(unsupported))

    def test_math(self):
        self.assertTrue(tools.verify_identity("(x+1)^2", "x**2+2x+1")["ok"])
        self.assertTrue(tools.verify_at("-x^2", {"x": 2}, -4)["ok"])
        self.assertTrue(tools.verify_at("2(x-1)", {"x": 3}, 4)["ok"])
        self.assertTrue(llm._try_symbolic("x=2", "4/2"))
        self.assertIsNone(llm._try_symbolic("这是我的答案", "4/2"))
        self.assertIsNone(llm._try_symbolic("x=1", "y=1"))
        self.assertEqual(json.loads(json.dumps(tools.solve_equation("2*x+1=5")))["solutions"], ["2"])

    def test_graph_points_checked_and_pole_allowed(self):
        scene = dict(title="函数", say="看图", lines=["$y=-x^2$"],
                     graph=dict(expr="-x**2", points=[[2, 4], [2, -4]]))
        card = live.make_card(scene, 1)
        self.assertEqual([it["y"] for it in card["items"] if it["type"] == "point"], [-4])
        scene["graph"] = dict(expr="1/(x-1)")
        self.assertTrue(any(it["type"] == "fn" for it in live.make_card(scene, 2)["items"]))

    def test_optional_bad_graph_preserves_text(self):
        scene = dict(title="分数", say="看图", lines=["短句"], fraction=[0, 0])
        card = live.make_card(scene, 1)
        self.assertEqual([item["type"] for item in card["items"]], ["text", "text"])

    def test_triangle(self):
        card = live.make_card(dict(title="直角三角形", say="看图", lines=["斜边"], triangle=[3, 4]), 1)
        self.assertEqual(card["items"][-1]["text"], "5")
        self.assertFalse(validate_script({"title": "几何", "cards": [card]}))


class StreamTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        home = Path(scratch.name)
        for obj, key, value in [
            (main, "ENV_PATH", home / ".env"), (store, "LESSON_DIR", home),
            (store, "PROGRESS_FILE", home / "progress.json"),
            (store, "DATA_DIR", home), (config, "LLM_API_KEY", ""),
            (config, "LLM_BASE_URL", "https://example.invalid/v1"), (config, "LLM_MODEL", "test"),
        ]:
            p = patch.object(obj, key, value)
            p.start()
            self.addCleanup(p.stop)
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def events(self, **args):
        r = await self.client.post("/api/lesson/stream", json=args)
        self.assertEqual(r.status_code, 200)
        return [json.loads(line) for line in r.text.splitlines()]

    async def test_local_modes_do_not_call_provider(self):
        with patch.object(llm, "_chat_stream", side_effect=AssertionError), patch.object(live, "references") as search:
            for topic in ["2x+1=5", "y=2x+1", "y=-x-1", "3/5"]:
                events = await self.events(input=topic)
                self.assertEqual([e["type"] for e in events], ["card"]*3 + ["done"])
                self.assertFalse(validate_script(events[-1]["lesson"]))
                self.assertEqual([e["card"] for e in events[:3]], events[-1]["lesson"]["cards"])
                self.assertTrue(events[-1]["lesson"]["local"])
            search.assert_not_called()

    async def test_no_key(self):
        self.assertEqual((await self.events(input="圆的面积"))[0]["type"], "error")

    async def test_first_card_does_not_wait(self):
        config.LLM_BASE_URL = "http://localhost:11434/v1"
        release = asyncio.Event()
        async def chunks(messages, **kwargs):
            self.assertLessEqual(kwargs["max_tokens"], 2600)
            for part in ('{"lesson":"示例","title":"一","say":"看这里","li', 'nes":["数一下"]}'):
                yield "text", part
            await release.wait()
            yield "text", '\n{"title":"二","say":"继续","lines":["结论"],"last":true}'
        with patch.object(llm, "_chat_stream", side_effect=chunks) as provider, patch.object(live, "references") as search:
            stream = live.stream_lesson("测试", "math")
            self.assertEqual((await anext(stream))["type"], "progress")
            card = await asyncio.wait_for(anext(stream), 3)
            self.assertEqual(card["index"], 0)
            release.set()
            rest = [e async for e in stream]
            self.assertEqual([e["type"] for e in rest], ["card", "done"])
            self.assertEqual(rest[-1]["lesson"]["cards"][0], card["card"])
            provider.assert_called_once()
            search.assert_not_called()

    async def test_interruption_never_commits_partial_data(self):
        config.LLM_BASE_URL = "http://localhost:11434/v1"
        async def chunks(*args, **kwargs):
            yield "text", '{"title":"一","say":"讲解","lines":["第一行"]}\n{"title":'
        with patch.object(llm, "_chat_stream", side_effect=chunks):
            ev = await self.events(input="中断")
        self.assertEqual([e["type"] for e in ev], ["progress", "card", "error"])
        self.assertEqual(store.list_lessons(), [])

    async def test_config_persistence(self):
        result = await self.client.post("/api/config", json=dict(model="lesson", base_url="http://127.0.0.1:11434/v1"))
        self.assertTrue(result.json()["llm_ready"])
        self.assertNotIn("Authorization", config.headers())
        self.assertEqual(dotenv_values(main.ENV_PATH)["JIANGTU_MODEL"], "lesson")
        self.assertEqual((await self.client.post("/api/config", json={"model": "bad\nname"})).status_code, 400)

    async def test_lesson_storage(self):
        lesson = (await self.events(input="3/5"))[-1]["lesson"]
        lesson["id"] = "case-one"
        store.save_lesson(lesson)
        (store.LESSON_DIR / "bad.json").write_text('{"cards":[null]}')
        self.assertEqual(len(store.list_lessons()), 1)
        self.assertTrue(store.rename_lesson("case-one", "新标题"))
        self.assertEqual(store.get_lesson("case-one")["title"], "新标题")
        self.assertTrue(store.delete_lesson("case-one"))

    async def test_zero_answer_and_grading_outage(self):
        config.LLM_BASE_URL = "http://localhost:11434/v1"
        payload = {"choices": [{"message": {"content": '{"q":"1-1","answer":0}'}}]}
        with patch.object(llm, "_chat", new=AsyncMock(return_value=payload)):
            self.assertEqual((await llm.make_quiz("测试"))["answer"], "0")
        with patch.object(llm, "_chat", new=AsyncMock(side_effect=RuntimeError("busy"))):
            result = await self.client.post("/api/quiz/check", json=dict(user="不懂", standard="2", question="测试"))
            self.assertIn("error", result.json())
            self.assertNotIn("correct", result.json())

    async def test_full_mode(self):
        config.LLM_BASE_URL = "http://localhost:11434/v1"
        card = live.make_card(dict(title="例子", say="内容", lines=["思路"]), 1)
        async def chunks(*args, **kwargs):
            yield "text", json.dumps({"title": "完整板书", "cards": [card]})
        with patch.object(llm, "_chat_stream", side_effect=chunks), patch.object(live, "references") as search:
            ev = await self.events(input="示例", mode="full")
            search.assert_not_called()
            self.assertEqual(ev[-1]["type"], "done")
            self.assertEqual(ev[-1]["lesson"]["cards"], [card])
