import type { Card, Lesson, SceneItem } from '../types'
import { itemBBox, LOGIC_W } from './layout'

/**
 * 版式纠正。
 *
 * AI 写出来的坐标经常挤在左边一小块，右边空一大片 —— 它不用"看"画面，
 * 所以没有居中意识。这里在渲染之前做一次平移：
 * 如果一整卡的内容都堆在一侧、占不到画面 55% 宽，就整体挪到中间。
 *
 * 有坐标系的卡不动 —— 那种左文右图的布局是刻意的。
 */

function shiftItem(it: SceneItem, dx: number) {
  const push = (p: { x: number }) => {
    p.x += dx
  }
  switch (it.type) {
    case 'text':
    case 'formula':
    case 'highlight':
    case 'box':
    case 'image':
    case 'steps':
      it.x += dx
      break
    case 'circle':
      it.cx += dx
      break
    case 'brace':
      it.x += dx
      break
    case 'arrow':
      push(it.from)
      push(it.to)
      break
    case 'polygon':
      it.points.forEach(push)
      break
    case 'angle':
      push(it.vertex)
      push(it.from)
      push(it.to)
      break
    default:
      break
  }
}

function normalizeCard(card: Card): Card {
  const items = card.items
  if (!items.length) return card
  // 有坐标系的卡保持原样
  if (items.some((i) => i.type === 'axes')) return card

  let x0 = Infinity
  let x1 = -Infinity
  for (const it of items) {
    if (it.type === 'fn' || it.type === 'point') continue
    const b = itemBBox(it, items)
    if (!Number.isFinite(b.x) || b.w <= 0) continue
    x0 = Math.min(x0, b.x)
    x1 = Math.max(x1, b.x + b.w)
  }
  if (!Number.isFinite(x0) || !Number.isFinite(x1)) return card

  const w = x1 - x0
  // 已经铺得够开，或者太窄没法判断，就不动
  if (w < 1 || w > LOGIC_W * 0.55) return card

  const center = (x0 + x1) / 2
  const dx = LOGIC_W / 2 - center
  if (Math.abs(dx) < 40) return card

  // 深拷贝后再挪，别改原对象
  const copy: Card = JSON.parse(JSON.stringify(card))
  copy.items.forEach((it) => shiftItem(it, dx))
  return copy
}

export function normalizeLesson(lesson: Lesson): Lesson {
  return {
    ...lesson,
    cards: lesson.cards.map((c) => {
      try {
        return normalizeCard(c)
      } catch {
        return c
      }
    }),
  }
}
