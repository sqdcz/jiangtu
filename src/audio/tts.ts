/** 旁白与答疑共用一个播放通道，旧请求完成时不能抢回播放权。 */
const cache = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()
let audio: HTMLAudioElement | null = null
let generation = 0
let paused = false
let deferred: (() => void) | null = null
let retryAfter = 0

export function ttsAvailable() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

export async function loadVoices() {
  return ttsAvailable() ? speechSynthesis.getVoices() : []
}

function speakLocal(text: string, opts: SpeakOptions, token: number) {
  if (token !== generation) return
  if (paused) {
    deferred = () => speakLocal(text, opts, token)
    return
  }
  if (!ttsAvailable()) { opts.onEnd?.(); return }
  const u = new SpeechSynthesisUtterance(text)
  const voices = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('zh'))
  const voice = voices.find(v => /Xiaoxiao|Huihui|Xiaoyi/.test(v.name)) ?? voices[0]
  if (voice) u.voice = voice
  u.lang = voice?.lang ?? 'zh-CN'
  u.rate = opts.rate ?? 1.06
  u.pitch = opts.pitch ?? 1
  u.onend = u.onerror = () => { if (token === generation) opts.onEnd?.() }
  speechSynthesis.resume()
  speechSynthesis.speak(u)
}

async function requestAudio(text: string): Promise<string | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5500)
  try {
    const response = await fetch('/api/tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }), signal: ctrl.signal,
    })
    if (!response.ok) throw new Error()
    const blob = await response.blob()
    if (blob.size < 200 || !blob.type.startsWith('audio/')) throw new Error()
    const url = URL.createObjectURL(blob)
    cache.set(text, url)
    if (cache.size > 24) {
      const oldest = cache.keys().next().value!
      URL.revokeObjectURL(cache.get(oldest)!)
      cache.delete(oldest)
    }
    return url
  } catch {
    retryAfter = Date.now() + 60000
    return null
  } finally {
    clearTimeout(timer)
    pending.delete(text)
  }
}

function fetchAudio(text: string) {
  if (cache.has(text)) return Promise.resolve(cache.get(text)!)
  if (pending.has(text)) return pending.get(text)!
  if (Date.now() < retryAfter) return Promise.resolve(null)
  const task = requestAudio(text)
  pending.set(text, task)
  return task
}

export interface SpeakOptions {
  rate?: number
  pitch?: number
  onEnd?: () => void
  local?: boolean
}

export async function say(text: string, opts: SpeakOptions = {}) {
  stopAll()
  const token = generation
  if (!text.trim()) { opts.onEnd?.(); return }
  const url = opts.local ? null : await fetchAudio(text)
  if (token !== generation) return
  if (!url) return speakLocal(text, opts, token)
  const a = new Audio(url)
  audio = a
  const fallback = () => {
    if (token !== generation || audio !== a) return
    audio = null
    speakLocal(text, opts, token)
  }
  a.onended = () => {
    if (token !== generation || audio !== a) return
    audio = null
    opts.onEnd?.()
  }
  a.onerror = fallback
  if (!paused) void a.play().catch(() => { if (!paused) fallback() })
}

export function prefetch(text: string) {
  if (text.trim()) void fetchAudio(text)
}

export function stopAll() {
  generation++
  paused = false
  deferred = null
  audio?.pause()
  audio = null
  if (ttsAvailable()) speechSynthesis.cancel()
}

export function pauseAll() {
  paused = true
  audio?.pause()
  if (ttsAvailable()) speechSynthesis.pause()
}

export function resumeAll() {
  paused = false
  const current = audio
  if (current) void current.play().catch(() => { if (!paused && audio === current) current.onerror?.(new Event('error')) })
  if (ttsAvailable()) speechSynthesis.resume()
  const next = deferred
  deferred = null
  next?.()
}
