import type { AxesItem, Card, FocusCue, SceneItem } from '../types'
import { activeFocus, appearProgress } from '../types'
import { itemBBox, makeMapper, sampleFn, estTextWidth, type BBox, type Mapper } from './layout'
import { evalFn } from './expr'

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

/** 描一圈背景色再写字，压在任何图形上都读得清 */
function haloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  color: string,
  bg = PALETTE.paper
) {
  ctx.lineWidth = 5
  ctx.lineJoin = 'round'
  ctx.strokeStyle = bg
  ctx.strokeText(text, x, y)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}

/**
 * 算出教鞭该点在目标的哪个位置。
 * 曲线和点是细的，包围盒中心往往是空的，所以钉在实体上。
 */
function pinOf(it: SceneItem, items: SceneItem[], t: number): { x: number; y: number } | null {
  if (it.type === 'fn') {
    const a = items.find((x) => x.id === it.axes) as AxesItem | undefined
    if (!a) return null
    const m = makeMapper(a)
    const dom: [number, number] =
      it.domain ?? [m.toData(m.box.x, 0).x, m.toData(m.box.x + m.box.w, 0).x]
    // 沿着已经画出来的那部分找，别指到还没画的地方
    const p = clamp(appearProgress(it, t), 0.12, 1)
    const xd = dom[0] + (dom[1] - dom[0]) * p * 0.62
    let yd: number
    try {
      yd = evalFn(it.expr, xd)
    } catch {
      return null
    }
    if (!Number.isFinite(yd)) return null
    const pt = m.toL(xd, yd)
    return {
      x: clamp(pt.x, m.box.x, m.box.x + m.box.w),
      y: clamp(pt.y, m.box.y, m.box.y + m.box.h),
    }
  }
  if (it.type === 'point') {
    const a = items.find((x) => x.id === it.axes) as AxesItem | undefined
    if (!a) return null
    return makeMapper(a).toL(it.x, it.y)
  }
  return null
}

export const PALETTE = {
  ink: '#1F1E1D',
  ink2: '#5F5E5A',
  ink3: '#8A8782',
  paper: '#FBFAF7',
  axis: '#9C9992',
  grid: '#E7E4DC',
  primary: '#2F6FED',
  warm: '#D85A30',
  green: '#3B6D11',
  amber: '#BA7517',
  hi: 'rgba(250,199,117,0.42)',
}

const FONT_STACK =
  '"HarmonyOS Sans SC","PingFang SC","Microsoft YaHei","Source Han Sans SC",system-ui,sans-serif'

function easeOut(p: number) {
  return 1 - Math.pow(1 - p, 3)
}

/** 应用出现动画的通用变换包装 */
function withAppear(
  ctx: CanvasRenderingContext2D,
  item: SceneItem,
  t: number,
  bbox: BBox,
  fn: () => void
) {
  const p = appearProgress(item, t)
  if (p <= 0) return
  const anim = item.anim ?? 'fade'
  const cx = bbox.x + bbox.w / 2
  const cy = bbox.y + bbox.h / 2

  ctx.save()
  ctx.globalAlpha *= p

  if (anim === 'rise') {
    ctx.translate(0, (1 - p) * 22)
  } else if (anim === 'grow') {
    const s = 0.86 + 0.14 * p
    ctx.translate(cx, cy)
    ctx.scale(s, s)
    ctx.translate(-cx, -cy)
  } else if (anim === 'sweep') {
    ctx.beginPath()
    ctx.rect(bbox.x - 4, bbox.y - 12, (bbox.w + 8) * p, bbox.h + 24)
    ctx.clip()
  }

  fn()
  ctx.restore()
}

function drawAxes(ctx: CanvasRenderingContext2D, a: AxesItem, t: number) {
  const p = appearProgress(a, t)
  if (p <= 0) return
  const m = makeMapper(a)
  const [dx0, dx1] = a.xRange
  const [dy0, dy1] = a.yRange

  ctx.save()
  ctx.globalAlpha *= p

  // 网格
  if (a.grid !== false) {
    ctx.strokeStyle = PALETTE.grid
    ctx.lineWidth = 1
    ctx.beginPath()
    const stepX = niceStep(dx1 - dx0)
    const stepY = niceStep(dy1 - dy0)
    for (let x = Math.ceil(dx0 / stepX) * stepX; x <= dx1 + 1e-9; x += stepX) {
      if (Math.abs(x) < 1e-9) continue
      const l = m.toL(x, dy0)
      ctx.moveTo(l.x, m.box.y)
      ctx.lineTo(l.x, m.box.y + m.box.h)
    }
    for (let y = Math.ceil(dy0 / stepY) * stepY; y <= dy1 + 1e-9; y += stepY) {
      if (Math.abs(y) < 1e-9) continue
      const l = m.toL(dx0, y)
      ctx.moveTo(m.box.x, l.y)
      ctx.lineTo(m.box.x + m.box.w, l.y)
    }
    ctx.stroke()
  }

  // 坐标轴
  ctx.strokeStyle = PALETTE.axis
  ctx.lineWidth = 1.8
  const ox = m.toL(0, 0)
  const hasX = dy0 <= 0 && dy1 >= 0
  const hasY = dx0 <= 0 && dx1 >= 0
  const xL = m.toL(dx0, 0).x
  const xR = m.toL(dx1, 0).x
  const yT = m.toL(0, dy1).y
  const yB = m.toL(0, dy0).y
  ctx.beginPath()
  if (hasX) {
    ctx.moveTo(xL, ox.y)
    ctx.lineTo(xR, ox.y)
  }
  if (hasY) {
    ctx.moveTo(ox.x, yB)
    ctx.lineTo(ox.x, yT)
  }
  ctx.stroke()

  // 轴末端小箭头
  ctx.fillStyle = PALETTE.axis
  if (hasX) tri(ctx, xR, ox.y, 0)
  if (hasY) tri(ctx, ox.x, yT, -Math.PI / 2)

  // 刻度数字
  if (a.tick !== false) {
    ctx.fillStyle = PALETTE.ink3
    ctx.font = `500 15px ${FONT_STACK}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    const stepX2 = niceStep(dx1 - dx0)
    for (let x = Math.ceil(dx0 / stepX2) * stepX2; x <= dx1 + 1e-9; x += stepX2) {
      if (Math.abs(x) < 1e-9) continue
      const l = m.toL(x, 0)
      ctx.fillText(fmt(x), l.x, (hasX ? ox.y : m.box.y + m.box.h) + 8)
    }
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    const stepY2 = niceStep(dy1 - dy0)
    for (let y = Math.ceil(dy0 / stepY2) * stepY2; y <= dy1 + 1e-9; y += stepY2) {
      if (Math.abs(y) < 1e-9) continue
      const l = m.toL(0, y)
      ctx.fillText(fmt(y), (hasY ? ox.x : m.box.x) - 9, l.y)
    }
    // 原点 O
    ctx.textAlign = 'right'
    ctx.textBaseline = 'top'
    ctx.fillText('O', ox.x - 8, ox.y + 8)
  }
  ctx.restore()
}

function tri(ctx: CanvasRenderingContext2D, x: number, y: number, rot: number) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(rot)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(-11, -5)
  ctx.lineTo(-11, 5)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function niceStep(span: number): number {
  const raw = span / 8
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const n = raw / mag
  const mult = n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10
  return mult * mag
}

function fmt(v: number): string {
  const r = Math.abs(v) < 1e-9 ? 0 : v
  return Number.isInteger(r) ? String(r) : r.toFixed(1).replace(/\.0$/, '')
}

function drawFn(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'fn' }>,
  t: number,
  items: SceneItem[]
) {
  const a = items.find((x) => x.id === it.axes) as AxesItem | undefined
  if (!a) return
  const m = makeMapper(a)
  const dom = it.domain ?? [m.toData(m.box.x, 0).x, m.toData(m.box.x + m.box.w, 0).x]
  const segs = sampleFn(it.expr, m, dom)
  const p = appearProgress(it, t)
  if (p <= 0) return

  const bbox = itemBBox(it, items)
  ctx.save()
  // 曲线不该画出坐标系，否则会漏到画面外面去
  ctx.beginPath()
  ctx.rect(m.box.x, m.box.y, m.box.w, m.box.h)
  ctx.clip()
  ctx.strokeStyle = it.color ?? PALETTE.primary
  ctx.lineWidth = it.width ?? 3.2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.globalAlpha *= p

  const anim = it.anim ?? 'draw'
  if (anim === 'draw') {
    // 沿总路径长度描边
    let total = 0
    for (const s of segs) for (let i = 1; i < s.length; i++) total += dist(s[i - 1], s[i])
    ctx.setLineDash([total, total])
    ctx.lineDashOffset = total * (1 - p)
  } else if (anim === 'sweep') {
    ctx.beginPath()
    ctx.rect(bbox.x - 4, bbox.y - 14, (bbox.w + 8) * p, bbox.h + 28)
    ctx.clip()
  }

  for (const s of segs) {
    ctx.beginPath()
    s.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)))
    ctx.stroke()
  }
  ctx.restore()
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function drawPoint(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'point' }>,
  t: number,
  items: SceneItem[]
) {
  const a = items.find((x) => x.id === it.axes) as AxesItem | undefined
  if (!a) return
  const m = makeMapper(a)
  const p = appearProgress(it, t)
  if (p <= 0) return
  const pos = m.toL(it.x, it.y)
  const r = (it.r ?? 7) * (0.4 + 0.6 * p)
  const color = it.color ?? PALETTE.warm

  ctx.save()
  ctx.globalAlpha *= Math.min(1, p * 1.4)

  if (it.guide) {
    ctx.strokeStyle = 'rgba(216,90,48,0.45)'
    ctx.lineWidth = 1.4
    ctx.setLineDash([5, 5])
    const bx = m.toL(it.x, 0)
    const by = m.toL(0, it.y)
    ctx.beginPath()
    ctx.moveTo(pos.x, pos.y)
    ctx.lineTo(bx.x, pos.y)
    ctx.moveTo(pos.x, pos.y)
    ctx.lineTo(pos.x, by.y)
    ctx.stroke()
    ctx.setLineDash([])
  }

  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#FFFFFF'
  ctx.lineWidth = 2
  ctx.stroke()

  if (it.label) {
    ctx.font = `600 19px ${FONT_STACK}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'bottom'
    haloText(ctx, it.label, pos.x + 12, pos.y - 10, color)
  }
  ctx.restore()
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'arrow' }>,
  t: number
) {
  const p = appearProgress(it, t)
  if (p <= 0) return
  const { from, to } = it
  ctx.save()
  ctx.globalAlpha *= p
  ctx.strokeStyle = it.color ?? PALETTE.warm
  ctx.lineWidth = it.width ?? 2.6
  ctx.lineCap = 'round'
  if (it.dash) ctx.setLineDash([8, 7])

  const ex = from.x + (to.x - from.x) * p
  const ey = from.y + (to.y - from.y) * p

  ctx.beginPath()
  ctx.moveTo(from.x, from.y)
  ctx.lineTo(ex, ey)
  ctx.stroke()
  ctx.setLineDash([])

  if (it.head !== false) {
    const ang = Math.atan2(to.y - from.y, to.x - from.x)
    ctx.save()
    ctx.translate(ex, ey)
    ctx.rotate(ang)
    ctx.fillStyle = it.color ?? PALETTE.warm
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(-14, -6.5)
    ctx.lineTo(-14, 6.5)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  if (it.label) {
    const mx = (from.x + to.x) / 2
    const my = (from.y + to.y) / 2
    ctx.font = `600 18px ${FONT_STACK}`
    ctx.fillStyle = it.color ?? PALETTE.warm
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText(it.label, mx, my - 8)
  }
  ctx.restore()
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/**
 * 教棍：从画面外伸进来的一根指示杆，末端落在目标上。
 * 切换目标时有 0.45s 的滑移动画 —— 因为位置由 t 纯函数推导，所以回拨/快进都正确。
 */
function drawPointer(
  ctx: CanvasRenderingContext2D,
  target: BBox,
  t: number,
  cueStart: number,
  prevTarget: BBox | null,
  note?: string,
  /** 指定的落点（例如曲线上的实际位置）。不传就取包围盒与射线的交点。 */
  pin?: { x: number; y: number } | null,
  /** 元素本身轮廓已经很清楚了，不用再框 */
  noBox?: boolean
) {
  const cx = target.x + target.w * 0.5
  const cy = target.y + target.h * 0.5

  // 从上一个目标滑过来
  const k = Math.min(1, Math.max(0, (t - cueStart) / 0.45))
  const e = easeOut(k)
  const fx = prevTarget ? prevTarget.x + prevTarget.w * 0.5 : cx
  const fy = prevTarget ? prevTarget.y + prevTarget.h * 0.5 : cy + 150
  const center = { x: fx + (cx - fx) * e, y: fy + (cy - fy) * e }

  // 教鞭从画面里"空的那一侧"伸进来，避免压到其他内容
  // 目标在左半 -> 从右下方来；目标在右半 -> 从左下方来
  const ang = cx < 640 ? Math.PI * 0.25 : Math.PI * 0.75
  const dx = Math.cos(ang)
  const dy = Math.sin(ang)

  let tip: { x: number; y: number }
  let start: { x: number; y: number }

  if (pin) {
    // 指到实体上：尖端落在目标本身，教鞭从这里往外走
    const pk = Math.min(1, k * 1.6)
    tip = { x: center.x + (pin.x - center.x) * pk, y: center.y + (pin.y - center.y) * pk }
    start = { x: tip.x + dx * 6, y: tip.y + dy * 6 }
  } else {
    const tx = target.w / 2 / Math.abs(dx)
    const ty = target.h / 2 / Math.abs(dy)
    const edge = Math.min(tx, ty)
    tip = { x: center.x + dx * edge, y: center.y + dy * edge }
    start = { x: center.x + dx * (edge + 9), y: center.y + dy * (edge + 9) }
  }

  // 指示光带：从目标斜着拖出一小段就淡掉，不横跨整个画面
  const len = 250
  const tail = { x: start.x + dx * len, y: start.y + dy * len }

  const opacity = Math.min(1, k * 2.2)

  ctx.save()
  ctx.globalAlpha *= opacity

  const grad = ctx.createLinearGradient(start.x, start.y, tail.x, tail.y)
  grad.addColorStop(0, 'rgba(186,117,23,0.85)')
  grad.addColorStop(0.45, 'rgba(186,117,23,0.3)')
  grad.addColorStop(1, 'rgba(186,117,23,0)')
  ctx.strokeStyle = grad
  ctx.lineWidth = 3.2
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(start.x, start.y)
  ctx.lineTo(tail.x, tail.y)
  ctx.stroke()

  // 端头光点（呼吸）
  const pulse = 1 + Math.sin(t * 3.4) * 0.13
  ctx.beginPath()
  ctx.arc(tip.x, tip.y, 10 * pulse, 0, Math.PI * 2)
  ctx.fillStyle = 'rgba(186,117,23,0.16)'
  ctx.fill()
  ctx.beginPath()
  ctx.arc(tip.x, tip.y, 4.4, 0, Math.PI * 2)
  ctx.fillStyle = '#BA7517'
  ctx.fill()

  // 目标框：虚线圆角框，缓慢流动
  if (!noBox) {
    const pad = 9
    ctx.strokeStyle = 'rgba(186,117,23,0.5)'
    ctx.lineWidth = 1.8
    ctx.setLineDash([6, 6])
    ctx.lineDashOffset = -t * 12
    roundRect(ctx, target.x - pad, target.y - pad, target.w + pad * 2, target.h + pad * 2, 10)
    ctx.stroke()
    ctx.setLineDash([])
  }

  // 旁注：放框外，优先右下方，出界就换位
  if (note) {
    ctx.font = `500 18px ${FONT_STACK}`
    const tw = estTextWidth(note, 18)
    const bw = tw + 22
    const bh = 36
    let bx = target.x + target.w - bw
    let by = target.y + target.h + 14
    if (by + bh > 700) by = target.y - bh - 14
    if (bx < 20) bx = 20
    if (bx + bw > 1260) bx = 1260 - bw

    ctx.fillStyle = 'rgba(255,253,248,0.97)'
    roundRect(ctx, bx, by, bw, bh, 9)
    ctx.fill()
    ctx.strokeStyle = 'rgba(186,117,23,0.42)'
    ctx.lineWidth = 1.2
    ctx.stroke()
    ctx.fillStyle = '#6B4E12'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(note, bx + 11, by + bh / 2)
  }
  ctx.restore()
}

function drawCircle(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'circle' }>,
  t: number
) {
  const p = appearProgress(it, t)
  if (p <= 0) return
  const anim = it.anim ?? 'fade'
  ctx.save()
  ctx.globalAlpha *= anim === 'draw' ? 1 : p

  if (it.fill) {
    ctx.beginPath()
    ctx.arc(it.cx, it.cy, it.r * (anim === 'grow' ? 0.6 + 0.4 * p : 1), 0, Math.PI * 2)
    ctx.fillStyle = it.fill
    ctx.fill()
  }

  ctx.strokeStyle = it.color ?? PALETTE.primary
  ctx.lineWidth = it.width ?? 2.6
  if (it.dash) ctx.setLineDash([8, 7])
  if (anim === 'draw') {
    const circ = 2 * Math.PI * it.r
    ctx.setLineDash([circ, circ])
    ctx.lineDashOffset = circ * (1 - p)
  }
  ctx.beginPath()
  ctx.arc(it.cx, it.cy, it.r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.setLineDash([])

  if (it.label) {
    ctx.font = `600 19px ${FONT_STACK}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    haloText(ctx, it.label, it.cx, it.cy - it.r - 8, it.color ?? PALETTE.primary)
  }
  ctx.restore()
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'polygon' }>,
  t: number
) {
  if (it.points.length < 2) return
  const p = appearProgress(it, t)
  if (p <= 0) return
  const anim = it.anim ?? 'draw'
  const pts = it.points

  ctx.save()
  ctx.globalAlpha *= anim === 'draw' ? 1 : p

  ctx.beginPath()
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)))
  if (it.closed !== false) ctx.closePath()

  if (it.fill) {
    ctx.fillStyle = it.fill
    ctx.fill()
  }

  ctx.strokeStyle = it.color ?? PALETTE.primary
  ctx.lineWidth = it.width ?? 2.6
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  if (anim === 'draw') {
    let total = 0
    for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i])
    if (it.closed !== false) total += dist(pts[pts.length - 1], pts[0])
    ctx.setLineDash([total, total])
    ctx.lineDashOffset = total * (1 - p)
  }
  ctx.stroke()
  ctx.setLineDash([])

  if (it.label) {
    const cx = pts.reduce((s, q) => s + q.x, 0) / pts.length
    const cy = pts.reduce((s, q) => s + q.y, 0) / pts.length
    ctx.font = `600 19px ${FONT_STACK}`
    ctx.fillStyle = it.color ?? PALETTE.primary
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(it.label, cx, cy)
  }
  ctx.restore()
}

function drawAngle(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'angle' }>,
  t: number
) {
  const p = appearProgress(it, t)
  if (p <= 0) return
  const r = it.r ?? 34
  const a1 = Math.atan2(it.from.y - it.vertex.y, it.from.x - it.vertex.x)
  const a2 = Math.atan2(it.to.y - it.vertex.y, it.to.x - it.vertex.x)
  // 取劣弧
  let d = a2 - a1
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2

  ctx.save()
  ctx.globalAlpha *= p
  ctx.strokeStyle = it.color ?? PALETTE.warm
  ctx.lineWidth = 2.2
  ctx.lineCap = 'round'

  if (it.right) {
    // 直角方块
    const s = r * 0.62
    const u1 = { x: Math.cos(a1) * s, y: Math.sin(a1) * s }
    const u2 = { x: Math.cos(a2) * s, y: Math.sin(a2) * s }
    ctx.beginPath()
    ctx.moveTo(it.vertex.x + u1.x, it.vertex.y + u1.y)
    ctx.lineTo(it.vertex.x + u1.x + u2.x, it.vertex.y + u1.y + u2.y)
    ctx.lineTo(it.vertex.x + u2.x, it.vertex.y + u2.y)
    ctx.stroke()
  } else {
    ctx.beginPath()
    ctx.arc(it.vertex.x, it.vertex.y, r, a1, a1 + d * p, d < 0)
    ctx.stroke()
  }

  if (it.label) {
    const mid = a1 + d / 2
    const lx = it.vertex.x + Math.cos(mid) * (r + 26)
    const ly = it.vertex.y + Math.sin(mid) * (r + 26)
    ctx.font = `600 19px ${FONT_STACK}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    haloText(ctx, it.label, lx, ly, it.color ?? PALETTE.warm)
  }
  ctx.restore()
}

function drawBrace(
  ctx: CanvasRenderingContext2D,
  it: Extract<SceneItem, { type: 'brace' }>,
  t: number
) {
  const p = appearProgress(it, t)
  if (p <= 0) return
  const dir = it.side === 'left' ? -1 : 1
  const x = it.x
  const y0 = it.y
  const y1 = it.y + it.h
  const ym = it.y + it.h / 2
  const w = 10
  const tip = 16

  ctx.save()
  ctx.globalAlpha *= p
  ctx.strokeStyle = it.color ?? PALETTE.ink3
  ctx.lineWidth = it.width ?? 2
  ctx.lineCap = 'round'

  // 括号主体：上下两段向中间收，中间出尖
  const h = (y1 - y0) * p
  const top = ym - h / 2
  const bot = ym + h / 2
  ctx.beginPath()
  ctx.moveTo(x, top)
  ctx.quadraticCurveTo(x + dir * w, top, x + dir * w, top + (ym - top) * 0.55)
  ctx.lineTo(x + dir * w, ym - 8)
  ctx.quadraticCurveTo(x + dir * w, ym, x + dir * w + tip, ym)
  ctx.quadraticCurveTo(x + dir * w, ym, x + dir * w, ym + 8)
  ctx.lineTo(x + dir * w, bot - (bot - ym) * 0.55)
  ctx.quadraticCurveTo(x + dir * w, bot, x, bot)
  ctx.stroke()

  if (it.label) {
    ctx.font = `500 18px ${FONT_STACK}`
    ctx.fillStyle = it.color ?? PALETTE.ink2
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(it.label, x + dir * (w + tip + 8), ym)
  }
  ctx.restore()
}

export interface DrawOptions {
  /** 逻辑坐标 -> 设备像素的比例 */
  scale: number
  showPointer: boolean
  /** DOM 元素的实测包围盒（文字/公式由浏览器排版，估算不准） */
  bboxes?: Map<string, BBox>
}

export function drawScene(
  ctx: CanvasRenderingContext2D,
  card: Card,
  t: number,
  opts: DrawOptions
) {
  const { scale } = opts
  ctx.save()
  ctx.scale(scale, scale)
  ctx.clearRect(0, 0, 1280, 720)
  ctx.fillStyle = PALETTE.paper
  ctx.fillRect(0, 0, 1280, 720)

  const items = card.items

  // 高亮/框 先画（在底层，像荧光笔垫在字下面）
  for (const it of items) {
    if (it.type !== 'highlight') continue
    withAppear(ctx, it, t, itemBBox(it, items), () => {
      const p = appearProgress(it, t)
      ctx.fillStyle = it.color ?? PALETTE.hi
      roundRect(ctx, it.x, it.y, it.w * p, it.h, it.radius ?? 6)
      ctx.fill()
    })
  }

  for (const it of items) {
    if (it.type !== 'axes') continue
    drawAxes(ctx, it, t)
  }

  for (const it of items) {
    if (it.type === 'circle') drawCircle(ctx, it, t)
    if (it.type === 'polygon') drawPolygon(ctx, it, t)
  }

  for (const it of items) {
    if (it.type === 'fn') drawFn(ctx, it, t, items)
  }

  for (const it of items) {
    if (it.type === 'point') drawPoint(ctx, it, t, items)
  }

  for (const it of items) {
    if (it.type === 'angle') drawAngle(ctx, it, t)
    if (it.type === 'arrow') drawArrow(ctx, it, t)
  }

  for (const it of items) {
    if (it.type === 'brace') drawBrace(ctx, it, t)
  }

  for (const it of items) {
    if (it.type !== 'box') continue
    withAppear(ctx, it, t, itemBBox(it, items), () => {
      ctx.strokeStyle = it.color ?? PALETTE.warm
      ctx.lineWidth = 2.2
      if (it.dash) ctx.setLineDash([8, 7])
      roundRect(ctx, it.x, it.y, it.w, it.h, it.radius ?? 12)
      ctx.stroke()
      ctx.setLineDash([])
      if (it.label) {
        ctx.font = `600 18px ${FONT_STACK}`
        ctx.fillStyle = it.color ?? PALETTE.warm
        ctx.textAlign = 'left'
        ctx.textBaseline = 'bottom'
        ctx.fillText(it.label, it.x + 4, it.y - 8)
      }
    })
  }

  // 教棍
  if (opts.showPointer) {
    const cue = activeFocus(card.focus, t)
    if (cue) {
      const targetItem = items.find((i) => i.id === cue.target)
      if (targetItem) {
        const boxOf = (it: SceneItem) => opts.bboxes?.get(it.id) ?? itemBBox(it, items)
        const bbox = boxOf(targetItem)
        const idx = card.focus!.findIndex((f) => f === cue)
        const prev = idx > 0 ? card.focus![idx - 1] : null
        let prevBox: BBox | null = null
        if (prev) {
          const pi = items.find((i) => i.id === prev.target)
          if (pi) prevBox = boxOf(pi)
        }
        const noBox = targetItem.type === 'circle' || targetItem.type === 'polygon'
        drawPointer(ctx, bbox, t, cue.at, prevBox, cue.note, pinOf(targetItem, items, t), noBox)
      }
    }
  }

  ctx.restore()
}

export type { FocusCue, Mapper }
