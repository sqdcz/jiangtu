import type { Card, Lesson } from '../types'
import { validateExpr } from './expr'

export type LessonEvent =
  | { type: 'progress'; cards?: number; chars?: number; hint?: string }
  | { type: 'think'; text: string; len?: number }
  | { type: 'card'; index: number; title: string; card: Card; local?: boolean }
  | { type: 'done'; lesson: Lesson }
  | { type: 'error'; message: string }

/** A network chunk may end inside a Chinese character, a JSON value, or a line break. */
export async function* readEvents(response: Response): AsyncGenerator<LessonEvent> {
  if (!response.ok || !response.body) throw new Error('课件服务暂不可用，请检查本地服务。')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      const lines = pending.split('\n')
      pending = done ? '' : lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.error || event.type === 'error') throw new Error(event.message || event.error || '生成失败')
        yield event
      }
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function assertPlayable(card: Card) {
  if (!card || !Number.isFinite(card.duration) || card.duration <= 0 ||
      !Array.isArray(card.items) || !card.items.length || typeof card.narration !== 'string') {
    throw new Error('课件缺少有效的板书或讲解。')
  }
  for (const item of card.items) {
    if (item.type === 'fn' && !validateExpr(item.expr).ok) throw new Error('曲线表达式无法绘制。')
    if (item.type === 'axes' && [item.xRange, item.yRange].some(
      r => !Array.isArray(r) || r.length !== 2 || !r.every(Number.isFinite) ||
        r[1] <= r[0] || r[1] - r[0] < 1e-7 || r.some(n => Math.abs(n) > 1e7)
    )) throw new Error('坐标轴范围无效。')
    if (item.type === 'steps' && !Array.isArray(item.lines)) throw new Error('推导步骤格式错误。')
    if (item.type === 'polygon' && !Array.isArray(item.points)) throw new Error('多边形格式错误。')
  }
}
