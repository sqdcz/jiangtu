import type {
  AxesItem,
  SceneItem,
  TextItem,
  FormulaItem,
  StepsItem,
  PointItem,
  FnItem,
} from '../types'
import { evalFn } from './expr'

export const LOGIC_W = 1280
export const LOGIC_H = 720

export interface BBox {
  x: number
  y: number
  w: number
  h: number
}

/** 判断字符是否为全角（中日韩 + 全角标点） */
function isWide(ch: string): boolean {
  const c = ch.codePointAt(0)!
  return (
    (c >= 0x2e80 && c <= 0x9fff) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x3000 && c <= 0x303f)
  )
}

/** 估算文字宽度（不依赖 DOM 测量，保证渲染是纯函数） */
export function estTextWidth(text: string, size: number, bold = false): number {
  let w = 0
  for (const ch of text) {
    if (ch === ' ') w += size * 0.32
    else if (isWide(ch)) w += size * (bold ? 1.03 : 1.0)
    else w += size * (bold ? 0.62 : 0.56)
  }
  return w
}

/** 坐标轴映射器：数据坐标 <-> 逻辑坐标 */
export interface Mapper {
  toL: (dx: number, dy: number) => { x: number; y: number }
  toData: (lx: number, ly: number) => { x: number; y: number }
  /** 每单位数据对应的逻辑像素 */
  sx: number
  sy: number
  /** 数据区域在逻辑画布上的实际矩形（等比模式下会小于 box） */
  box: BBox
}

export function makeMapper(a: AxesItem): Mapper {
  const [dx0, dx1] = a.xRange
  const [dy0, dy1] = a.yRange
  const spanX = dx1 - dx0 || 1
  const spanY = dy1 - dy0 || 1

  let sx = a.w / spanX
  let sy = a.h / spanY

  // 数学教学中 x/y 单位长度必须相等，否则斜率的视觉会骗人
  if (a.equal !== false) {
    const s = Math.min(sx, sy)
    sx = s
    sy = s
  }

  const realW = spanX * sx
  const realH = spanY * sy
  const offX = (a.w - realW) / 2
  const offY = (a.h - realH) / 2

  return {
    sx,
    sy,
    box: { x: a.x + offX, y: a.y + offY, w: realW, h: realH },
    toL: (dx, dy) => ({
      x: a.x + offX + (dx - dx0) * sx,
      y: a.y + offY + (dy1 - dy) * sy,
    }),
    toData: (lx, ly) => ({
      x: dx0 + (lx - a.x - offX) / sx,
      y: dy1 - (ly - a.y - offY) / sy,
    }),
  }
}

/** 找出某个 axes id 对应的 mapper */
export function findMapper(items: SceneItem[], axesId: string): Mapper | null {
  const a = items.find((it) => it.id === axesId && it.type === 'axes') as AxesItem | undefined
  return a ? makeMapper(a) : null
}

function textBBox(it: TextItem): BBox {
  const size = it.size ?? 28
  const lines = it.text.split('\n')
  const lh = size * (it.lh ?? 1.45)
  let maxW = 0
  for (const l of lines) maxW = Math.max(maxW, estTextWidth(l, size, it.weight === 'bold'))
  let x = it.x
  if (it.align === 'center') x -= maxW / 2
  else if (it.align === 'right') x -= maxW
  return { x, y: it.y - size, w: maxW, h: lh * lines.length }
}

function formulaBBox(it: FormulaItem): BBox {
  const size = it.size ?? 30
  const w = estTextWidth(it.tex.replace(/\\[a-zA-Z]+|[{}^_]/g, 'x'), size * 0.62)
  let x = it.x
  if (it.align === 'center') x -= w / 2
  else if (it.align === 'right') x -= w
  return { x, y: it.y - size * 0.8, w: Math.max(w, size), h: size * 1.3 }
}

function stepsBBox(it: StepsItem): BBox {
  const size = it.size ?? 30
  const gap = it.gap ?? size * 1.9
  let maxW = 0
  for (const l of it.lines) maxW = Math.max(maxW, estTextWidth(l, size))
  let x = it.x
  if (it.center) x -= maxW / 2
  return { x, y: it.y - size, w: maxW, h: gap * it.lines.length }
}

/** 计算任意元素的逻辑包围盒，供教棍定位 */
export function itemBBox(it: SceneItem, items: SceneItem[]): BBox {
  switch (it.type) {
    case 'text':
      return textBBox(it)
    case 'formula':
      return formulaBBox(it)
    case 'steps':
      return stepsBBox(it)
    case 'axes':
      return { x: it.x, y: it.y, w: it.w, h: it.h }
    case 'highlight':
    case 'box':
      return { x: it.x, y: it.y, w: it.w, h: it.h }
    case 'image':
      return { x: it.x, y: it.y, w: it.w, h: it.h }
    case 'circle':
      return { x: it.cx - it.r, y: it.cy - it.r, w: it.r * 2, h: it.r * 2 }
    case 'polygon': {
      if (!it.points.length) return { x: 0, y: 0, w: 1, h: 1 }
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity
      for (const p of it.points) {
        x0 = Math.min(x0, p.x)
        y0 = Math.min(y0, p.y)
        x1 = Math.max(x1, p.x)
        y1 = Math.max(y1, p.y)
      }
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
    }
    case 'angle': {
      const r = it.r ?? 34
      const xs = [it.vertex.x, it.from.x, it.to.x]
      const ys = [it.vertex.y, it.from.y, it.to.y]
      return {
        x: Math.min(...xs) - r,
        y: Math.min(...ys) - r,
        w: Math.max(...xs) - Math.min(...xs) + r * 2,
        h: Math.max(...ys) - Math.min(...ys) + r * 2,
      }
    }
    case 'brace':
      return {
        x: it.side === 'left' ? it.x - 26 : it.x,
        y: it.y,
        w: 26,
        h: it.h,
      }
    case 'arrow': {
      const x = Math.min(it.from.x, it.to.x)
      const y = Math.min(it.from.y, it.to.y)
      return {
        x,
        y,
        w: Math.abs(it.to.x - it.from.x),
        h: Math.abs(it.to.y - it.from.y),
      }
    }
    case 'point': {
      const m = findMapper(items, it.axes)
      if (!m) return { x: it.x, y: it.y, w: 1, h: 1 }
      const p = m.toL(it.x, it.y)
      const r = it.r ?? 7
      return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 }
    }
    case 'fn': {
      const m = findMapper(items, it.axes)
      if (!m) return { x: 0, y: 0, w: 1, h: 1 }
      return fnBBox(it, m)
    }
    default:
      return { x: 0, y: 0, w: 1, h: 1 }
  }
}

/** 采样函数，返回逻辑坐标点列（过滤掉非有限值，自动断开） */
// A curve has identical geometry across animation frames. Keep only the last few views.
const samples = new Map<string, Array<Array<{ x: number; y: number }>>>()

export function sampleFn(
  expr: string,
  m: Mapper,
  domain: [number, number],
  steps = 480
): Array<Array<{ x: number; y: number }>> {
  const key = JSON.stringify([expr, domain, steps, m.box, m.sx, m.sy, m.toL(0, 0)])
  const cached = samples.get(key)
  if (cached) return cached
  const segs: Array<Array<{ x: number; y: number }>> = []
  let cur: Array<{ x: number; y: number }> = []
  const lastY = m.toData(0, m.box.y + m.box.h).y
  const topY = m.toData(0, m.box.y).y
  const span = Math.abs(topY - lastY) || 1

  for (let i = 0; i <= steps; i++) {
    const dx = domain[0] + ((domain[1] - domain[0]) * i) / steps
    let dy: number
    try {
      dy = evalFn(expr, dx)
    } catch {
      continue
    }
    if (!Number.isFinite(dy)) {
      if (cur.length > 1) segs.push(cur)
      cur = []
      continue
    }
    // 超出视野太多的截断，避免巨大竖线
    if (Math.abs(dy) > span * 12) {
      if (cur.length > 1) segs.push(cur)
      cur = []
      continue
    }
    cur.push(m.toL(dx, dy))
  }
  if (cur.length > 1) segs.push(cur)
  if (samples.size >= 32) samples.delete(samples.keys().next().value!)
  samples.set(key, segs)
  return segs
}

function intersect(a: BBox, b: BBox): BBox {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.w, b.x + b.w)
  const y1 = Math.min(a.y + a.h, b.y + b.h)
  if (x1 <= x0 || y1 <= y0) return b
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export function fnBBox(it: FnItem, m: Mapper): BBox {
  const dom = it.domain ?? [
    m.toData(m.box.x, 0).x,
    m.toData(m.box.x + m.box.w, 0).x,
  ]
  const segs = sampleFn(it.expr, m, dom)
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity
  for (const s of segs)
    for (const p of s) {
      x0 = Math.min(x0, p.x)
      y0 = Math.min(y0, p.y)
      x1 = Math.max(x1, p.x)
      y1 = Math.max(y1, p.y)
    }
  if (!Number.isFinite(x0)) return m.box
  // 曲线可能画出坐标系范围，教棍框只框住看得见的部分
  return intersect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, m.box)
}
