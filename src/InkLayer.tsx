import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { LOGIC_H, LOGIC_W } from './engine/layout'

export type InkTool = 'pen' | 'marker' | 'eraser'

interface Stroke {
  tool: InkTool
  color: string
  width: number
  points: Array<{ x: number; y: number }>
}

export interface InkHandle {
  undo: () => void
  clear: () => void
  isEmpty: () => boolean
  /** 导出墨迹层单独的 PNG（透明背景），调试用 */
  toDataURL: () => string
}

interface Props {
  enabled: boolean
  tool: InkTool
  color: string
  width: number
  /** 有墨迹时回调，用来让外部显示"已标注" */
  onInkChange?: (hasInk: boolean) => void
}

const InkLayer = forwardRef<InkHandle, Props>(function InkLayer(
  { enabled, tool, color, width, onInkChange },
  ref
) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const strokes = useRef<Stroke[]>([])
  const current = useRef<Stroke | null>(null)
  const dprRef = useRef(2)

  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    dprRef.current = dpr
    cv.width = LOGIC_W * dpr
    cv.height = LOGIC_H * dpr
    const ctx = cv.getContext('2d')
    if (ctx) {
      ctx.scale(dpr, dpr)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
    }
  }, [])

  function ctxOf() {
    return canvasRef.current?.getContext('2d') ?? null
  }

  function applyStyle(ctx: CanvasRenderingContext2D, s: Stroke) {
    if (s.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out'
      ctx.globalAlpha = 1
      ctx.strokeStyle = 'rgba(0,0,0,1)'
      ctx.lineWidth = s.width * 2.2
    } else if (s.tool === 'marker') {
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 0.32
      ctx.strokeStyle = s.color
      ctx.lineWidth = s.width * 3.4
    } else {
      ctx.globalCompositeOperation = 'source-over'
      ctx.globalAlpha = 1
      ctx.strokeStyle = s.color
      ctx.lineWidth = s.width
    }
  }

  /** 全量重绘（撤销后、窗口变化时用） */
  function redraw() {
    const ctx = ctxOf()
    if (!ctx) return
    ctx.save()
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0)
    ctx.clearRect(0, 0, LOGIC_W, LOGIC_H)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const s of strokes.current) {
      if (s.points.length < 2) continue
      applyStyle(ctx, s)
      ctx.beginPath()
      ctx.moveTo(s.points[0].x, s.points[0].y)
      for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y)
      ctx.stroke()
    }
    ctx.restore()
  }

  useImperativeHandle(ref, () => ({
    undo() {
      strokes.current.pop()
      redraw()
      onInkChange?.(strokes.current.length > 0)
    },
    clear() {
      strokes.current = []
      redraw()
      onInkChange?.(false)
    },
    isEmpty() {
      return strokes.current.length === 0
    },
    toDataURL() {
      return canvasRef.current?.toDataURL('image/png') ?? ''
    },
  }))

  function toLogic(e: React.PointerEvent) {
    const cv = canvasRef.current!
    const r = cv.getBoundingClientRect()
    return {
      x: ((e.clientX - r.left) / r.width) * LOGIC_W,
      y: ((e.clientY - r.top) / r.height) * LOGIC_H,
    }
  }

  function onDown(e: React.PointerEvent) {
    if (!enabled) return
    e.preventDefault()
    const cv = canvasRef.current!
    cv.setPointerCapture(e.pointerId)
    const p = toLogic(e)
    const s: Stroke = { tool, color, width, points: [p] }
    current.current = s
    strokes.current.push(s)
  }

  function onMove(e: React.PointerEvent) {
    if (!enabled || !current.current) return
    e.preventDefault()
    const p = toLogic(e)
    const s = current.current
    const last = s.points[s.points.length - 1]
    if (Math.hypot(p.x - last.x, p.y - last.y) < 1.6) return
    s.points.push(p)

    // 增量画最后一段，不整条重绘
    const ctx = ctxOf()
    if (!ctx) return
    applyStyle(ctx, s)
    ctx.beginPath()
    ctx.moveTo(last.x, last.y)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }

  function onUp(e: React.PointerEvent) {
    if (!current.current) return
    e.preventDefault()
    current.current = null
    onInkChange?.(strokes.current.length > 0)
  }

  return (
    <canvas
      ref={canvasRef}
      className={`ink-layer ${enabled ? 'on' : ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    />
  )
})

export default InkLayer
