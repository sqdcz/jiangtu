/**
 * 讲透 · 剧本 DSL
 *
 * 设计原则：
 * 1. 渲染是时间 t 的纯函数 —— 所以任意跳转、回拨、暂停都是零成本的
 * 2. 画面元素只描述"是什么"和"什么时候出现"，不描述"每一帧画什么"
 * 3. 坐标系是逻辑坐标 1280x720，与实际分辨率解耦
 * 4. 每个元素有稳定 id，教棍(focus)靠 id 指过去
 */

export type Vec = { x: number; y: number }

export type Ease = 'linear' | 'out' | 'inOut' | 'back'

export type AnimName =
  | 'fade' // 透明度 0→1
  | 'rise' // 上浮出现
  | 'sweep' // 从左向右擦出（适合坐标轴、直线）
  | 'draw' // 沿路径描绘（适合曲线、手写感）
  | 'grow' // 从中心放大
  | 'none'

export interface ItemBase {
  id: string
  /** 在本卡内第几秒出现 */
  at: number
  anim?: AnimName
  /** 动画时长，默认 0.5s */
  animDur?: number
  ease?: Ease
  color?: string
  /** 该元素何时消失（可选） */
  hideAt?: number
  /** 是否可以被教棍指向（默认 true） */
  focusable?: boolean
}

/** 纯文字块 */
export interface TextItem extends ItemBase {
  type: 'text'
  text: string
  x: number
  y: number
  size?: number
  align?: 'left' | 'center' | 'right'
  weight?: 'normal' | 'bold'
  /** 行高倍数 */
  lh?: number
}

/** LaTeX 公式（DOM 渲染，走 KaTeX） */
export interface FormulaItem extends ItemBase {
  type: 'formula'
  tex: string
  x: number
  y: number
  size?: number
  align?: 'left' | 'center' | 'right'
}

/** 二维坐标系（直角坐标） */
export interface AxesItem extends ItemBase {
  type: 'axes'
  x: number
  y: number
  w: number
  h: number
  xRange: [number, number]
  yRange: [number, number]
  grid?: boolean
  tick?: boolean
  /** 是否强制 x/y 单位等长，默认 true（教学正确性） */
  equal?: boolean
}

/** 函数曲线：y = f(x)，挂在某个 axes 上 */
export interface FnItem extends ItemBase {
  type: 'fn'
  axes: string
  expr: string
  domain?: [number, number]
  /** 画多粗 */
  width?: number
}

/** 坐标点 */
export interface PointItem extends ItemBase {
  type: 'point'
  axes: string
  x: number
  y: number
  label?: string
  r?: number
  /** 到坐标轴的虚线 */
  guide?: boolean
}

/** 线段 / 箭头（逻辑坐标，不挂 axes） */
export interface ArrowItem extends ItemBase {
  type: 'arrow'
  from: Vec
  to: Vec
  label?: string
  head?: boolean
  dash?: boolean
  width?: number
}

/** 荧光笔高亮块 */
export interface HighlightItem extends ItemBase {
  type: 'highlight'
  x: number
  y: number
  w: number
  h: number
  radius?: number
}

/** 方框圈住某块区域（讲"看这里"） */
export interface BoxItem extends ItemBase {
  type: 'box'
  x: number
  y: number
  w: number
  h: number
  radius?: number
  label?: string
  dash?: boolean
}

/** 图片（例如题目原图、示意图） */
export interface ImageItem extends ItemBase {
  type: 'image'
  src: string
  x: number
  y: number
  w: number
  h: number
}

/** 圆（几何题、单位圆） */
export interface CircleItem extends ItemBase {
  type: 'circle'
  cx: number
  cy: number
  r: number
  fill?: string
  dash?: boolean
  label?: string
  width?: number
}

/** 多边形（可填充，画三角形、四边形） */
export interface PolygonItem extends ItemBase {
  type: 'polygon'
  points: Vec[]
  fill?: string
  closed?: boolean
  label?: string
  width?: number
}

/** 角标记：在顶点处画一段弧，标注角度 */
export interface AngleItem extends ItemBase {
  type: 'angle'
  vertex: Vec
  /** 一条边上的一点 */
  from: Vec
  /** 另一条边上的一点 */
  to: Vec
  label?: string
  /** 弧半径 */
  r?: number
  right?: boolean
}

/** 大括号：把一组内容括起来加说明 */
export interface BraceItem extends ItemBase {
  type: 'brace'
  x: number
  y: number
  h: number
  label: string
  side?: 'left' | 'right'
  width?: number
}

/** 竖排步骤条（解方程的分步推导） */
export interface StepsItem extends ItemBase {
  type: 'steps'
  x: number
  y: number
  gap?: number
  size?: number
  lines: string[]
  /** 每行之间是否画等号连接 */
  center?: boolean
}

export type SceneItem =
  | TextItem
  | FormulaItem
  | AxesItem
  | FnItem
  | PointItem
  | ArrowItem
  | HighlightItem
  | BoxItem
  | ImageItem
  | CircleItem
  | PolygonItem
  | AngleItem
  | BraceItem
  | StepsItem

export type FocusMode = 'point' | 'circle' | 'underline' | 'side'

/**
 * 教棍指令：在某个时刻，把教棍指到某个元素上。
 * 这是"老师感"的关键 —— 讲到哪里，注意力就跟到哪里。
 */
export interface FocusCue {
  at: number
  /** 目标元素 id */
  target: string
  mode?: FocusMode
  /** 教棍旁边的小批注 */
  note?: string
  /** 持续到几秒（不写则到本卡结束或下一条 cue） */
  until?: number
}

/** 一张卡 = 一个镜头 = 一段可独立播放/回退的讲解单元 */
export interface Card {
  id: string
  duration: number
  /** 老师说的话（送 TTS） */
  narration: string
  items: SceneItem[]
  focus?: FocusCue[]
  /** 标题（用于目录跳转） */
  title?: string
  /** 标记为可以停下来的提问点 */
  checkpoint?: boolean
}

export interface Lesson {
  local?: boolean
  id: string
  title: string
  subject: 'math' | 'physics' | 'chemistry' | 'chinese' | 'english' | 'other'
  grade?: string
  summary?: string
  cards: Card[]
}

/* ---------- 运行时辅助 ---------- */

/** 元素出现进度 0→1 */
export function appearProgress(item: ItemBase, t: number): number {
  const dur = item.animDur ?? 0.5
  if (t < item.at) return 0
  if (dur <= 0) return 1
  const p = Math.min(1, (t - item.at) / dur)
  return applyEase(p, item.ease ?? 'out')
}

export function applyEase(p: number, ease: Ease): number {
  switch (ease) {
    case 'linear':
      return p
    case 'out':
      return 1 - Math.pow(1 - p, 3)
    case 'inOut':
      return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2
    case 'back': {
      const c1 = 1.70158
      const c3 = c1 + 1
      return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2)
    }
    default:
      return p
  }
}

/** 当前时刻生效的 focus cue */
export function activeFocus(focus: FocusCue[] | undefined, t: number): FocusCue | null {
  if (!focus || focus.length === 0) return null
  let cur: FocusCue | null = null
  for (let i = 0; i < focus.length; i++) {
    const cue = focus[i]
    if (cue.at <= t) {
      const next = focus[i + 1]
      const end = cue.until ?? (next ? next.at : Infinity)
      if (t < end) cur = cue
    }
  }
  return cur
}
