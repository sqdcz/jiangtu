"""工具层：给 AI 装上"手脚"和"验算纸"。

核心原则：AI 说出来的每个数学结论，都要能被这里独立验证一次。
验不过的内容不许展示给学生 —— 这是"别教错人"的最后一道闸。

设计上刻意保持纯本地、无网络、纯符号计算，速度快且结果确定。
"""

from __future__ import annotations

import math
from typing import Any

import sympy as sp

from . import web
from sympy.parsing.sympy_parser import (
    convert_xor,
    implicit_multiplication_application,
    parse_expr,
    standard_transformations,
)

TRANSFORMS = standard_transformations + (
    implicit_multiplication_application,
    convert_xor,
)

SAFE_SYMBOLS = {
    "x": sp.Symbol("x"),
    "y": sp.Symbol("y"),
    "z": sp.Symbol("z"),
    "t": sp.Symbol("t"),
    "n": sp.Symbol("n"),
    "a": sp.Symbol("a"),
    "b": sp.Symbol("b"),
    "c": sp.Symbol("c"),
    "k": sp.Symbol("k"),
    "m": sp.Symbol("m"),
}


def parse(s: str):
    """把学生/模型写的表达式转成 sympy 表达式。宽松模式，容忍 2x 这种写法。"""
    s = s.strip()
    s = s.replace("−", "-").replace("×", "*").replace("÷", "/").replace("（", "(").replace("）", ")")
    s = s.replace("^", "**") if "^" in s and "**" not in s else s
    return parse_expr(s, local_dict=SAFE_SYMBOLS, transformations=TRANSFORMS, evaluate=True)


# ---------------------------------------------------------------- 验算

def verify_identity(lhs: str, rhs: str) -> dict[str, Any]:
    """判断两个表达式是否恒等。例：verify_identity("(x+1)**2", "x**2+2x+1")"""
    try:
        a = parse(lhs)
        b = parse(rhs)
        diff = sp.simplify(a - b)
        ok = diff == 0
        return {"ok": ok, "detail": "恒等" if ok else f"差为 {sp.sstr(diff)}"}
    except Exception as e:
        return {"ok": False, "detail": f"解析失败：{e}"}


def verify_at(expr: str, values: dict[str, float], expected: float, tol: float = 1e-6) -> dict[str, Any]:
    """把值代进去算，看是否等于 expected。"""
    try:
        e = parse(expr)
        subs = {SAFE_SYMBOLS[k]: v for k, v in values.items() if k in SAFE_SYMBOLS}
        got = complex(sp.N(e.subs(subs)))
        if abs(got.imag) > 1e-9:
            return {"ok": False, "detail": f"结果为复数 {got}"}
        ok = abs(got.real - expected) <= tol
        return {"ok": ok, "got": got.real, "detail": "对得上" if ok else f"实际是 {got.real:g}"}
    except Exception as e:
        return {"ok": False, "detail": f"计算出错：{e}"}


def solve_equation(eq: str, var: str = "x") -> dict[str, Any]:
    """解方程。eq 写成 "2*x+1=5" 或 "x^2-4=0"。"""
    try:
        if "=" in eq:
            l, r = eq.split("=", 1)
            expr = parse(l) - parse(r)
        else:
            expr = parse(eq)
        v = SAFE_SYMBOLS[var]
        sols = sp.solve(expr, v)
        return {"ok": True, "solutions": [sp.sstr(s) for s in sols], "raw": sols}
    except Exception as e:
        return {"ok": False, "detail": f"求解失败：{e}"}


def factor(expr: str) -> dict[str, Any]:
    try:
        return {"ok": True, "result": sp.sstr(sp.factor(parse(expr)))}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


def derivative(expr: str, var: str = "x") -> dict[str, Any]:
    try:
        v = SAFE_SYMBOLS[var]
        return {"ok": True, "result": sp.sstr(sp.diff(parse(expr), v))}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


def integral(expr: str, var: str = "x") -> dict[str, Any]:
    try:
        v = SAFE_SYMBOLS[var]
        return {"ok": True, "result": sp.sstr(sp.integrate(parse(expr), v))}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


def numeric(expr: str, values: dict[str, float] | None = None) -> dict[str, Any]:
    """数值代入，供 AI 快速试探。"""
    try:
        e = parse(expr)
        if values:
            subs = {SAFE_SYMBOLS[k]: v for k, v in values.items() if k in SAFE_SYMBOLS}
            e = e.subs(subs)
        val = sp.N(e)
        return {"ok": True, "value": float(val) if val.is_real else str(val)}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


def check_cycle(expr: str, var: str = "x", max_test: int = 6) -> dict[str, Any]:
    """斜率/单调性抽样：给 AI 判断函数走向用。"""
    try:
        e = parse(expr)
        v = SAFE_SYMBOLS[var]
        d = sp.diff(e, v)
        pts = []
        for i in range(max_test):
            xv = -2 + i
            try:
                yv = float(sp.N(e.subs(v, xv)))
                dv = float(sp.N(d.subs(v, xv)))
                pts.append({"x": xv, "y": round(yv, 4), "slope": round(dv, 4)})
            except Exception:
                continue
        return {"ok": True, "points": pts}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


# ---------------------------------------------------------------- 工具清单

TOOL_SCHEMA = web.TOOL_SCHEMA + [
    {
        "type": "function",
        "function": {
            "name": "verify_identity",
            "description": "验证两个表达式是否恒等，用于检查变形、配方、展开是否正确",
            "parameters": {
                "type": "object",
                "properties": {
                    "lhs": {"type": "string", "description": "左边表达式"},
                    "rhs": {"type": "string", "description": "右边表达式"},
                },
                "required": ["lhs", "rhs"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "verify_at",
            "description": "把具体数值代入表达式验算结果，用于检查算得对不对",
            "parameters": {
                "type": "object",
                "properties": {
                    "expr": {"type": "string", "description": "要计算的表达式"},
                    "values": {"type": "object", "description": '变量取值，如 {"x": 2}'},
                    "expected": {"type": "number", "description": "你认为的结果"},
                },
                "required": ["expr", "values", "expected"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "solve_equation",
            "description": "解方程，用于确认题目答案",
            "parameters": {
                "type": "object",
                "properties": {
                    "eq": {"type": "string", "description": "方程，如 2*x+1=5"},
                    "var": {"type": "string", "description": "未知数，默认 x"},
                },
                "required": ["eq"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "numeric",
            "description": "数值代入求值，用于试探函数取值",
            "parameters": {
                "type": "object",
                "properties": {
                    "expr": {"type": "string"},
                    "values": {"type": "object"},
                },
                "required": ["expr"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "check_cycle",
            "description": "抽样查看函数的走向和斜率，用于讲增减性、最值",
            "parameters": {
                "type": "object",
                "properties": {
                    "expr": {"type": "string"},
                    "var": {"type": "string"},
                },
                "required": ["expr"],
            },
        },
    },
]

TOOL_FUNCS = {
    "web_search": web.web_search,
    "fetch_url": web.fetch_url,
    "verify_identity": verify_identity,
    "verify_at": verify_at,
    "solve_equation": solve_equation,
    "numeric": numeric,
    "check_cycle": check_cycle,
    "factor": factor,
    "derivative": derivative,
    "integral": integral,
}


def call_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
    fn = TOOL_FUNCS.get(name)
    if not fn:
        return {"ok": False, "detail": f"没有这个工具：{name}"}
    try:
        return fn(**args)
    except TypeError as e:
        return {"ok": False, "detail": f"参数不对：{e}"}
    except Exception as e:
        return {"ok": False, "detail": str(e)}
