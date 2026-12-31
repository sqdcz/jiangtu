import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  type MutableRefObject,
} from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import type { Card, FormulaItem, SceneItem, StepsItem, TextItem } from './types'
import { appearProgress } from './types'
import { drawScene } from './engine/renderer'
import { LOGIC_H, LOGIC_W } from './engine/layout'

export interface StageHandle {
  render: (card: Card, t: number) => void
}

interface Props {
  card: Card
}

const Stage = forwardRef<StageHandle, Props>(function Stage({ card }, ref) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  /** id -> 内层（承担动画的元素） */
  const nodeMap = useRef(new Map<string, HTMLDivElement>())
  /** id -> 浏览器实测的包围盒（逻辑坐标） */
  const measured = useRef(new Map<string, { x: number; y: number; w: number; h: number }>())
  const scaleRef = useRef(1)
  const revision = useRef(0)
  const painted = useRef<{ card: Card; time: number; revision: number }>()

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return

    let raf = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = wrap.clientWidth || 1
      revision.current++
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(w * (LOGIC_H / LOGIC_W) * dpr)
      scaleRef.current = (w * dpr) / LOGIC_W
      if (layerRef.current) {
        layerRef.current.style.transform = `scale(${w / LOGIC_W})`
      }
    }
    resize()
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(resize)
    })
    ro.observe(wrap)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [])

  /** 浏览器实测 DOM 元素尺寸，供教棍精确框住文字/公式 */
  const measure = (c: Card) => {
    const layer = layerRef.current
    if (!layer) return
    const map = measured.current
    revision.current++
    map.clear()
    for (const it of c.items) {
      if (it.type !== 'text' && it.type !== 'formula' && it.type !== 'steps') continue
      const inner = nodeMap.current.get(it.id)
      const wrap = inner?.parentElement as HTMLElement | undefined
      if (!wrap) continue
      const w = wrap.offsetWidth
      const h = wrap.offsetHeight
      if (!w || !h) continue
      const align = wrap.dataset.align
      let x = wrap.offsetLeft
      if (align === 'center') x -= w / 2
      else if (align === 'right') x -= w
      map.set(it.id, { x, y: wrap.offsetTop, w, h })
    }
  }

  useImperativeHandle(ref, () => ({
    render(c: Card, t: number) {
      const canvas = canvasRef.current
      const ctx = canvas?.getContext('2d')
      if (!ctx) return
      const last = painted.current
      if (last?.card === c && last.time === t && last.revision === revision.current) return
      painted.current = { card: c, time: t, revision: revision.current }
      drawScene(ctx, c, t, {
        scale: scaleRef.current,
        showPointer: true,
        bboxes: measured.current,
      })
      // 调试用：暴露实测尺寸
      ;(window as any).__jtBBox = Object.fromEntries(measured.current)

      for (const it of c.items) {
        const el = nodeMap.current.get(it.id)
        if (!el) continue
        if (it.hideAt !== undefined && t >= it.hideAt) {
          el.style.opacity = '0'
          continue
        }
        const p = appearProgress(it, t)
        el.style.opacity = String(p)
        const anim = it.anim ?? 'fade'
        if (anim === 'rise') {
          el.style.transform = `translateY(${((1 - p) * 22).toFixed(2)}px)`
        } else if (anim === 'grow') {
          el.style.transform = `scale(${(0.86 + 0.14 * p).toFixed(3)})`
        } else {
          el.style.transform = 'none'
        }
      }
    },
  }))

  const domItems = useMemo(
    () => card.items.filter((it) => it.type === 'text' || it.type === 'formula' || it.type === 'steps'),
    [card]
  )

  // 卡片换好后量一次尺寸；字体加载完再量一次（否则字宽会偏）
  useEffect(() => {
    measure(card)
    let alive = true
    const t1 = setTimeout(() => alive && measure(card), 120)
    ;(document as any).fonts?.ready?.then(() => {
      if (alive) measure(card)
    })
    return () => {
      alive = false
      clearTimeout(t1)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card])

  return (
    <div className="stage-wrap" ref={wrapRef}>
      <canvas ref={canvasRef} className="stage-canvas" />
      <div className="stage-layer" ref={layerRef}>
        {domItems.map((it) => {
          if (it.type === 'text') return <DomText key={it.id} it={it} reg={nodeMap} />
          if (it.type === 'formula') return <DomFormula key={it.id} it={it} reg={nodeMap} />
          if (it.type === 'steps') return <DomSteps key={it.id} it={it} reg={nodeMap} />
          return null
        })}
      </div>
    </div>
  )
})

function useRegister(id: string, reg: MutableRefObject<Map<string, HTMLDivElement>>) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (el.current) reg.current.set(id, el.current)
    return () => {
      reg.current.delete(id)
    }
  }, [id, reg])
  return el
}

function DomText({ it, reg }: { it: TextItem; reg: MutableRefObject<Map<string, HTMLDivElement>> }) {
  const el = useRegister(it.id, reg)
  const size = it.size ?? 28
  const box: React.CSSProperties = {
    position: 'absolute',
    left: it.x,
    top: it.y - size,
    fontSize: size,
    lineHeight: `${size * (it.lh ?? 1.45)}px`,
    color: it.color ?? '#1F1E1D',
    textAlign: it.align ?? 'left',
    whiteSpace: 'pre-wrap',
    width: 'fit-content',
    maxWidth: it.align === 'center' ? 900 : 560,
    pointerEvents: 'none',
  }
  if (it.align === 'center') {
    box.left = it.x
    box.transform = 'translateX(-50%)'
  } else if (it.align === 'right') {
    box.left = it.x
    box.transform = 'translateX(-100%)'
  }
  return (
    <div style={box} data-align={it.align ?? 'left'}>
      <div
        ref={el}
        style={{ opacity: 0, fontWeight: it.weight === 'bold' ? 600 : 400 }}
      >
        {it.text}
      </div>
    </div>
  )
}

function DomFormula({
  it,
  reg,
}: {
  it: FormulaItem
  reg: MutableRefObject<Map<string, HTMLDivElement>>
}) {
  const el = useRegister(it.id, reg)
  const size = it.size ?? 30
  const html = useMemo(() => {
    try {
      return katex.renderToString(it.tex, { throwOnError: false, displayMode: false })
    } catch {
      return null
    }
  }, [it.tex])

  const box: React.CSSProperties = {
    position: 'absolute',
    left: it.x,
    top: it.y - size * 1.15,
    fontSize: size,
    color: it.color ?? '#1F1E1D',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    lineHeight: 1,
  }
  if (it.align === 'center') {
    box.transform = 'translateX(-50%)'
  } else if (it.align === 'right') {
    box.transform = 'translateX(-100%)'
  }

  return (
    <div style={box} data-align={it.align ?? 'left'}>
      {html === null ? <div ref={el} style={{ opacity: 0 }}>{it.tex}</div> :
        <div ref={el} style={{ opacity: 0 }} dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  )
}

function DomSteps({
  it,
  reg,
}: {
  it: StepsItem
  reg: MutableRefObject<Map<string, HTMLDivElement>>
}) {
  const el = useRegister(it.id, reg)
  const size = it.size ?? 30
  const gap = it.gap ?? size * 1.9
  const box: React.CSSProperties = {
    position: 'absolute',
    left: it.x,
    top: it.y - size,
    fontSize: size,
    lineHeight: `${gap}px`,
    color: it.color ?? '#1F1E1D',
    whiteSpace: 'pre',
    pointerEvents: 'none',
  }
  if (it.center) {
    box.transform = 'translateX(-50%)'
    box.textAlign = 'center'
  }
  return (
    <div style={box} data-align={it.center ? 'center' : 'left'}>
      <div ref={el} style={{ opacity: 0 }}>
        {it.lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  )
}

export default Stage
