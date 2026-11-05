/**
 * 语音合成
 * 优先走后端 edge-tts（晓晓，自然好听），失败自动退回浏览器自带语音。
 * 合成的音频按文本缓存，回退进度条重播时不用重新请求。
 */

let cached: SpeechSynthesisVoice[] = []
const blobCache = new Map<string, string>()
let audio: HTMLAudioElement | null = null
let remoteOK = true

/* ---------------- 本地（兜底） ---------------- */

export function ttsAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    if (!ttsAvailable()) return resolve([])
    const get = () => {
      const vs = speechSynthesis.getVoices()
      if (vs.length) {
        cached = vs
        resolve(vs)
      }
    }
    get()
    if (!cached.length) {
      speechSynthesis.onvoiceschanged = () => get()
      setTimeout(() => resolve(cached), 800)
    }
  })
}

const PREFERRED = ['Xiaoxiao', 'Xiaoyi', 'Yunxi', 'Huihui', 'Yaoyao', 'Kangkang']

export function pickChineseVoice(): SpeechSynthesisVoice | null {
  if (!cached.length) cached = ttsAvailable() ? speechSynthesis.getVoices() : []
  const zh = cached.filter((v) => v.lang.toLowerCase().startsWith('zh'))
  if (!zh.length) return null
  for (const key of PREFERRED) {
    const hit = zh.find((v) => v.name.includes(key))
    if (hit) return hit
  }
  return zh[0]
}

function speakLocal(text: string, opts: SpeakOptions) {
  if (!ttsAvailable() || !text.trim()) return
  speechSynthesis.cancel()
  const u = new SpeechSynthesisUtterance(text)
  const v = pickChineseVoice()
  if (v) u.voice = v
  u.lang = v?.lang ?? 'zh-CN'
  u.rate = opts.rate ?? 1.06
  u.pitch = opts.pitch ?? 1.0
  u.onend = () => opts.onEnd?.()
  speechSynthesis.speak(u)
}

/* ---------------- 远端（首选） ---------------- */

async function fetchAudio(text: string): Promise<string | null> {
  const hit = blobCache.get(text)
  if (hit) return hit
  try {
    const r = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    if (!r.ok) {
      remoteOK = false
      return null
    }
    const blob = await r.blob()
    if (blob.size < 200) {
      remoteOK = false
      return null
    }
    const url = URL.createObjectURL(blob)
    blobCache.set(text, url)
    return url
  } catch {
    remoteOK = false
    return null
  }
}

/* ---------------- 对外 ---------------- */

export interface SpeakOptions {
  rate?: number
  pitch?: number
  onEnd?: () => void
}

/** 说一句话。自动选最合适的方式。 */
export async function say(text: string, opts: SpeakOptions = {}) {
  stopAll()
  if (!text.trim()) return

  if (remoteOK) {
    const url = await fetchAudio(text)
    if (url) {
      try {
        const a = new Audio(url)
        audio = a
        a.onended = () => opts.onEnd?.()
        await a.play()
        return
      } catch {
        /* 自动播放被拦或解码失败，走本地 */
      }
    }
  }
  speakLocal(text, opts)
}

/** 预取音频，减少下一句开讲前的等待 */
export function prefetch(text: string) {
  if (remoteOK && text.trim()) void fetchAudio(text)
}

export function stopAll() {
  if (audio) {
    try {
      audio.pause()
      audio.currentTime = 0
    } catch {
      /* ignore */
    }
    audio = null
  }
  if (ttsAvailable()) speechSynthesis.cancel()
}

export function pauseAll() {
  if (audio) {
    try {
      audio.pause()
    } catch {
      /* ignore */
    }
  }
  if (ttsAvailable()) speechSynthesis.pause()
}

export function resumeAll() {
  if (audio) {
    void audio.play().catch(() => {})
  }
  if (ttsAvailable()) speechSynthesis.resume()
}
