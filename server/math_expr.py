"""Parse the small school-math grammar shared by grading and the board."""

from __future__ import annotations

import ast
import math
import re

import sympy as sp

SYMBOLS = {letter: sp.Symbol(letter) for letter in "xyztnabckm"}
FUNCTIONS = {
    "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "asin": sp.asin, "acos": sp.acos,
    "atan": sp.atan, "sqrt": sp.sqrt, "abs": sp.Abs, "ln": sp.log, "log": lambda x: sp.log(x, 10),
    "exp": sp.exp, "floor": sp.floor, "ceil": sp.ceiling, "round": lambda x: sp.floor(x + sp.Rational(1, 2)),
}
CONSTANTS = {"pi": sp.pi, "e": sp.E}


def parse(text: str):
    """Build SymPy nodes directly, including implicit products such as 2x and x(x+1)."""
    source = text.strip().translate(str.maketrans("−×÷（）＋－", "-*/()+-")).replace("π", "pi")
    source = source.replace("^", "**")
    if len(source) > 256:
        raise ValueError("表达式过长")
    tokens = re.findall(r"\d+\.?\d*|\.\d+|[A-Za-z]+|\*\*|\S", source)
    parts = []
    value = False
    for token in tokens:
        word = token.lower()
        number = bool(re.fullmatch(r"\d+\.?\d*|\.\d+", word))
        if not number and word not in ("+", "-", "*", "/", "**", "(", ")") and (
            word not in SYMBOLS and word not in CONSTANTS and word not in FUNCTIONS
        ):
            if word.isalpha() and all(c in SYMBOLS for c in word):
                word = "*".join(word)
            else:
                raise ValueError("无法识别的符号")
        if value and (word[0].isalpha() or word == "("):
            parts.append("*")
        parts.append(word)
        value = number or word == ")" or word[0].isalpha() and word not in FUNCTIONS
    tree = ast.parse(" ".join(parts), mode="eval")
    if sum(1 for _ in ast.walk(tree)) > 100:
        raise ValueError("表达式过于复杂")

    def visit(node):
        if isinstance(node, ast.Constant) and type(node.value) in (float, int):
            if abs(node.value) > 10**16:
                raise ValueError("数字过大")
            return sp.Rational(str(node.value))
        if isinstance(node, ast.Name):
            if node.id in SYMBOLS:
                return SYMBOLS[node.id]
            if node.id in CONSTANTS:
                return CONSTANTS[node.id]
        if isinstance(node, ast.UnaryOp):
            if isinstance(node.op, ast.USub):
                return -visit(node.operand)
            if isinstance(node.op, ast.UAdd):
                return visit(node.operand)
        if isinstance(node, ast.BinOp):
            left, right = visit(node.left), visit(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if isinstance(node.op, ast.Div):
                return left / right
            if isinstance(node.op, ast.Pow):
                if right.is_number and abs(complex(right)) > 100:
                    raise ValueError("指数过大")
                if isinstance(left, sp.Rational) and max(int(left.p).bit_length(), int(left.q).bit_length()) > 512:
                    raise ValueError("底数过大")
                return left ** right
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and len(node.args) == 1:
            func = FUNCTIONS.get(node.func.id)
            if func:
                return func(visit(node.args[0]))
        raise ValueError("无法识别的数学表达式")

    result = visit(tree.body)
    if result.has(sp.zoo, sp.nan, sp.oo, -sp.oo):
        raise ValueError("表达式没有有限值")
    return result


def curve(expr: str):
    parsed = parse(expr)
    if parsed.free_symbols - {SYMBOLS["x"]}:
        raise ValueError("函数只能含未知数 x")
    return parsed


def curve_y(parsed, x: float) -> float | None:
    try:
        result = float(parsed.subs(SYMBOLS["x"], x))
        return result if math.isfinite(result) else None
    except (ValueError, TypeError, OverflowError):
        return None
