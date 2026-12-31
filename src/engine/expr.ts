/**
 * 极简数学表达式求值器。
 * 不用 eval / new Function —— AI 生成的内容不可信，走白名单解析更安全。
 *
 * 支持：数字、变量 x、+ - * / ^ 、括号、一元负号
 * 函数：sin cos tan asin acos atan sqrt abs ln log exp floor ceil round
 * 常量：pi e
 */

type Tok =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'op'; v: string }

const FUNCS: Record<string, (n: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sqrt: Math.sqrt,
  abs: Math.abs,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
}

const CONSTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (/[0-9.]/.test(c)) {
      let j = i
      while (j < src.length && /[0-9.]/.test(src[j])) j++
      const value = Number(src.slice(i, j))
      if (!Number.isFinite(value)) throw new Error('数字格式错误')
      out.push({ k: 'num', v: value })
      i = j
      continue
    }
    if (/[a-zA-Z_]/.test(c)) {
      let j = i
      while (j < src.length && /[a-zA-Z_0-9]/.test(src[j])) j++
      out.push({ k: 'id', v: src.slice(i, j).toLowerCase() })
      i = j
      continue
    }
    if (src.startsWith('**', i)) {
      out.push({ k: 'op', v: '^' })
      i += 2
      continue
    }
    if ('+-*/^()'.includes(c)) {
      out.push({ k: 'op', v: c })
      i++
      continue
    }
    // 全角/中文符号容错
    const map: Record<string, string> = {
      '（': '(',
      '）': ')',
      '×': '*',
      '÷': '/',
      '－': '-',
      '＋': '+',
      '−': '-',
    }
    if (map[c]) {
      out.push({ k: 'op', v: map[c] })
      i++
      continue
    }
    throw new Error(`无法识别的字符: ${c}`)
  }
  return out
}

export function compile(expr: string): (x: number) => number {
  const toks: Tok[] = []
  for (const token of tokenize(expr.replace(/π/g, 'pi'))) {
    const prev = toks[toks.length - 1]
    const endsValue = prev && (prev.k === 'num' || prev.v === ')' || prev.v === 'x' || prev.v === 'pi' || prev.v === 'e')
    if (endsValue && (token.k === 'id' || token.v === '(')) toks.push({ k: 'op', v: '*' })
    toks.push(token)
  }
  let pos = 0
  let currentX = 0

  const peek = () => toks[pos]
  const eat = (v?: string) => {
    const t = toks[pos]
    if (!t) throw new Error('表达式意外结束')
    if (v && !(t.k === 'op' && t.v === v)) throw new Error(`期望 ${v}`)
    pos++
    return t
  }

  // 表达式 := 项 (('+'|'-') 项)*
  function parseExpr(): number {
    let v = parseTerm()
    while (peek()?.k === 'op' && (peek() as any).v.match(/^[+-]$/)) {
      const op = (eat() as any).v
      const r = parseTerm()
      v = op === '+' ? v + r : v - r
    }
    return v
  }

  // 项 := 一元 (('*'|'/') 一元)*
  function parseTerm(): number {
    let v = parseUnary()
    while (peek()?.k === 'op' && (peek() as any).v.match(/^[*/]$/)) {
      const op = (eat() as any).v
      const r = parseUnary()
      v = op === '*' ? v * r : v / r
    }
    return v
  }

  // 幂 := 原子 ('^' 一元)?  —— 右结合
  function parsePow(): number {
    const base = parseAtom()
    if (peek()?.k === 'op' && (peek() as any).v === '^') {
      eat('^')
      const exp = parseUnary()
      return Math.pow(base, exp)
    }
    return base
  }

  // 一元 := ('-'|'+') 一元 | 幂
  function parseUnary(): number {
    const t = peek()
    if (t?.k === 'op' && (t.v === '-' || t.v === '+')) {
      eat()
      const v = parseUnary()
      return t.v === '-' ? -v : v
    }
    return parsePow()
  }

  function parseAtom(): number {
    const t = peek()
    if (!t) throw new Error('表达式不完整')
    if (t.k === 'num') {
      eat()
      return t.v
    }
    if (t.k === 'op' && t.v === '(') {
      eat('(')
      const v = parseExpr()
      eat(')')
      return v
    }
    if (t.k === 'id') {
      eat()
      const name = t.v
      // 函数调用
      if (peek()?.k === 'op' && (peek() as any).v === '(') {
        eat('(')
        const arg = parseExpr()
        eat(')')
        const f = FUNCS[name]
        if (!f) throw new Error(`未知函数: ${name}`)
        return f(arg)
      }
      if (name === 'x') {
        return currentX
      }
      if (name in CONSTS) return CONSTS[name]
      if (name in FUNCS) throw new Error(`${name} 需要参数`)
      throw new Error(`未知变量: ${name}`)
    }
    throw new Error('无法解析')
  }

  return (x: number) => {
    currentX = x
    pos = 0
    const value = parseExpr()
    if (pos !== toks.length) throw new Error('表达式末尾有多余内容')
    return value
  }
}

const cache = new Map<string, (x: number) => number>()

export function evalFn(expr: string, x: number): number {
  let f = cache.get(expr)
  if (!f) {
    f = compile(expr)
    cache.set(expr, f)
  }
  return f(x)
}

/** 判断解析是否成功，用于 AI 输出的自检 */
export function validateExpr(expr: string): { ok: boolean; error?: string } {
  try {
    const f = compile(expr)
    f(1) // 只检查语法，x=1 可以在定义域以外
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e.message }
  }
}
