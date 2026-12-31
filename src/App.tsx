import { useEffect, useReducer, useRef, useState } from 'react'
import Stage, { type StageHandle } from './Stage'
import InkLayer, { type InkHandle, type InkTool } from './InkLayer'
import { makeMapper } from './engine/layout'
import { normalizeLesson } from './engine/normalize'
import type { Lesson } from './types'
import { assertPlayable, readEvents } from './engine/stream'
import { DEMO_LESSONS } from './lessons'
import { MicAsr } from './audio/asr'
import { loadVoices, pauseAll, prefetch, resumeAll, say, stopAll, ttsAvailable } from './audio/tts'

const DEMO: Lesson = DEMO_LESSONS[0]

type MicState = 'idle' | 'connecting' | 'listening' | 'thinking'

const LEVEL_NAMES = ['入门', '熟练', '有点绕', '压轴']

const PRESETS = [
  { name: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', tip: '' },
  {
    name: '通义千问',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    tip: '',
  },
  {
    name: '豆包',
    url: 'https://ark.cn-beijing.volces.com/api/v3',
    model: '',
    tip: '模型名要填你在火山方舟创建的接入点 ID，一般是 ep- 开头',
  },
  { name: '本地', url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', tip: 'Ollama 默认地址' },
]

interface QuizItem {
  q: string
  answer: string
  solution: string
  level: number
}

export default function App() {
  const [lesson, setLesson] = useState<Lesson>(DEMO)
  const stageRef = useRef<StageHandle>(null)
  const inkRef = useRef<InkHandle>(null)
  const stageBoxRef = useRef<HTMLDivElement>(null)
  /** 思考内容用 ref 存一份。async 函数里的 state 是旧闭包，取不到最新值 */
  const thinkRef = useRef('')
  /** 播放状态放 ref，避免每帧 setState */
  const play = useRef({ idx: 0, t: 0, playing: false })
  const [, bump] = useReducer((x: number) => x + 1, 0)

  const [subtitle, setSubtitle] = useState('')
  /** 是否已经开始过。没开始前盖一层封面，否则打开就是一块白板 */
  const [started, setStarted] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [myLessons, setMyLessons] = useState<any[]>([])
  const [genSave, setGenSave] = useState(true)
  const [showPrompts, setShowPrompts] = useState(false)
  const [promptTab, setPromptTab] = useState<'teacher' | 'lesson'>('teacher')
  const [prompts, setPrompts] = useState<any>(null)
  const [teacherDraft, setTeacherDraft] = useState('')
  const [lessonDraft, setLessonDraft] = useState('')
  const [promptSaving, setPromptSaving] = useState(false)
  const [promptMsg, setPromptMsg] = useState('')
  /** 手写标注 */
  const [drawMode, setDrawMode] = useState(false)
  const [inkTool, setInkTool] = useState<InkTool>('pen')
  const [inkColor, setInkColor] = useState('#E24B4A')
  const [hasInk, setHasInk] = useState(false)
  const [isFull, setIsFull] = useState(false)
  const [ttsOn, setTtsOn] = useState(ttsAvailable())
  const [mic, setMic] = useState<MicState>('idle')
  /** 说话方式：按住说话 / 点一下开始 */
  const [pttMode, setPttMode] = useState<'hold' | 'toggle'>(() => {
    try {
      return (localStorage.getItem('jt-ptt-mode') as 'hold' | 'toggle') || 'hold'
    } catch {
      return 'hold'
    }
  })
  const [heard, setHeard] = useState('')
  const [qa, setQa] = useState<Array<{ q: string; a: string; failed?: boolean }>>([])

  const [tab, setTab] = useState<'ask' | 'quiz'>('ask')
  const [quiz, setQuiz] = useState<QuizItem | null>(null)
  const [quizInput, setQuizInput] = useState('')
  const [quizResult, setQuizResult] = useState<{ correct: boolean; feedback: string } | null>(null)
  const [quizLoading, setQuizLoading] = useState(false)
  const [quizLevel, setQuizLevel] = useState(1)
  const [quizCount, setQuizCount] = useState(0)
  const [stats, setStats] = useState<any>(null)
  const [exporting, setExporting] = useState(false)
  const [exportStep, setExportStep] = useState('')

  const [showCfg, setShowCfg] = useState(false)
  const [cfg, setCfg] = useState<{
    llm_ready: boolean
    base_url: string
    model: string
    key_hint: string
  } | null>(null)
  const [keyInput, setKeyInput] = useState('')
  const [baseUrlInput, setBaseUrlInput] = useState('')
  const [modelInput, setModelInput] = useState('')
  const [cfgSaving, setCfgSaving] = useState(false)
  const [cfgMsg, setCfgMsg] = useState('')

  const [showNew, setShowNew] = useState(false)
  const [draft, setDraft] = useState('')
  const [genning, setGenning] = useState(false)
  const [genProg, setGenProg] = useState({ cards: 0, chars: 0, hint: '' })
  const [genElapsed, setGenElapsed] = useState(0)
  const [genThink, setGenThink] = useState('')
  const [thinkOpen, setThinkOpen] = useState(false)
  const [genThinkLen, setGenThinkLen] = useState(0)
  const [lastThink, setLastThink] = useState('')
  const [showLastThink, setShowLastThink] = useState(false)
  const [imgPreview, setImgPreview] = useState('')
  const [imgBusy, setImgBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [genErr, setGenErr] = useState('')

  const [mode, setMode] = useState<'live' | 'full'>('live')
  const [useSearch, setUseSearch] = useState(false)
  const [notice, setNotice] = useState('')
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [quizError, setQuizError] = useState('')
  const [micHint, setMicHint] = useState('')
  const [micError, setMicError] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [partial, setPartial] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const streamRef = useRef<AbortController | null>(null)
  const questionRef = useRef<AbortController | null>(null)
  const qaBox = useRef<HTMLDivElement>(null)
  const quizSource = useRef('')
  const quizCard = useRef(0)
  const speakPending = useRef(false)
  const voiceDeadline = useRef(0)
  const asrRef = useRef<MicAsr | null>(null)
  /** 提问前是否在播放，答完要接着讲 */
  const wasPlayingRef = useRef(false)
  const stopping = useRef(false)
  const ttsOnRef = useRef(ttsOn)
  ttsOnRef.current = ttsOn
  const lessonRef = useRef(lesson)

  const totalDur = lessonRef.current.cards.reduce((s, c) => s + c.duration, 0)
  const globalT =
    lessonRef.current.cards.slice(0, play.current.idx).reduce((s, c) => s + c.duration, 0) + play.current.t

  useEffect(() => {
    void loadVoices()
    void fetch('/api/health').then(r => r.json()).then(d => {
      if (d.asr && !d.asr.ready) setMicHint(d.asr.available
        ? '未安装语音模型，可直接打字'
        : '轻量版支持文字提问，语音输入需完整版')
    }).catch(() => {})
    return () => {
      streamRef.current?.abort()
      questionRef.current?.abort()
      asrRef.current?.close()
      stopAll()
    }
  }, [])

  useEffect(() => {
    if (qaBox.current) qaBox.current.scrollTop = qaBox.current.scrollHeight
  }, [qa, tab])

  /* ---------- 播放引擎 ---------- */
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    let frame = 0

    const loop = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.06)
      last = now
      const p = play.current
      if (p.playing) {
        const cards = lessonRef.current.cards
        const cur = cards[p.idx]
        const atEnd = p.t >= cur.duration
        p.t = Math.min(cur.duration, p.t + dt)
        if (p.t >= cur.duration && (!speakPending.current || now >= voiceDeadline.current)) {
          if (p.idx + 1 < cards.length) {
            p.idx++
            p.t = 0
            enterCard(p.idx)
            bump()
          } else if (streamRef.current) {
            setWaiting(true)
          } else {
            p.playing = false
            setWaiting(false)
            bump()
          }
        }
        if (!atEnd && ++frame % 8 === 0) bump()
      }
      stageRef.current?.render(lessonRef.current.cards[p.idx], p.t)
      raf = requestAnimationFrame(loop)
    }

    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function replaceLesson(l: Lesson, autoplay: boolean) {
    if (!l.cards.length) throw new Error('课件没有可播放的内容')
    l.cards.forEach(assertPlayable)
    questionRef.current?.abort()
    questionRef.current = null
    asrRef.current?.close()
    asrRef.current = null
    wasPlayingRef.current = false
    stopping.current = false
    speakPending.current = false
    stopAll()
    setAsking(false)
    setQuestion('')
    setMic('idle')
    setMicError('')
    setHeard('')
    setWaiting(false)
    setPartial(false)
    setNotice('')
    setDrawMode(false)
    inkRef.current?.clear()
    play.current = { idx: 0, t: 0, playing: autoplay }
    lessonRef.current = l
    setLesson(l)
    setStarted(autoplay)
    setPickerOpen(false)
    setSubtitle('')
    setQa([])
    setQuiz(null)
    setQuizInput('')
    setQuizResult(null)
    setQuizLoading(false)
    setQuizError('')
    setQuizCount(0)
    quizCard.current = 0
    setShowLastThink(false)
    setLastThink('')
    if (autoplay) enterCard(0)
  }

  function switchLesson(l: Lesson) {
    if (exporting) return
    cancelGeneration()
    replaceLesson(l, false)
  }

  function startFromCover() {
    setStarted(true)
    play.current.playing = true
    enterCard(play.current.idx)
    bump()
  }

  function narrate(text: string) {
    speakPending.current = true
    voiceDeadline.current = performance.now() + Math.max(15000, text.length * 450 + 6000)
    void say(text, {
      local: lessonRef.current.local,
      onEnd: () => { speakPending.current = false },
    })
  }

  function enterCard(idx: number) {
    setWaiting(false)
    const card = lessonRef.current.cards[idx]
    setSubtitle(card.narration)
    speakPending.current = false
    stopAll()
    if (ttsOnRef.current && play.current.playing) {
      narrate(card.narration)
      const next = lessonRef.current.cards[idx + 1]
      if (next && !lessonRef.current.local) prefetch(next.narration)
    }
  }

  function togglePlay() {
    if (exporting) return
    setStarted(true)
    wasPlayingRef.current = false
    const p = play.current
    const cards = lessonRef.current.cards
    if (!p.playing && !streamRef.current && p.idx === cards.length - 1 && p.t >= cards[p.idx].duration) {
      p.idx = 0
      p.t = 0
    }
    p.playing = !p.playing
    if (p.playing) {
      if (p.t < 0.15 || (!speakPending.current && p.t < cards[p.idx].duration)) enterCard(p.idx)
      else resumeAll()
    } else {
      pauseAll()
    }
    bump()
  }

  function seekGlobal(gt: number) {
    if (exporting) return
    wasPlayingRef.current = false
    setWaiting(false)
    setStarted(true)
    let acc = 0
    for (let i = 0; i < lessonRef.current.cards.length; i++) {
      const d = lessonRef.current.cards[i].duration
      if (gt < acc + d || i === lessonRef.current.cards.length - 1) {
        const changed = play.current.idx !== i
        play.current.idx = i
        play.current.t = Math.max(0, Math.min(d, gt - acc))
        if (changed) enterCard(i)
        stageRef.current?.render(lessonRef.current.cards[i], play.current.t)
        bump()
        return
      }
      acc += d
    }
  }

  function gotoCard(delta: number) {
    if (exporting) return
    wasPlayingRef.current = false
    setStarted(true)
    const next = Math.max(0, Math.min(lessonRef.current.cards.length - 1, play.current.idx + delta))
    if (next === play.current.idx) return
    play.current.idx = next
    play.current.t = 0
    enterCard(next)
    stageRef.current?.render(lessonRef.current.cards[next], 0)
    bump()
  }

  function toggleTts() {
    const v = !ttsOn
    setTtsOn(v)
    if (!v) {
      speakPending.current = false
      stopAll()
      if (wasPlayingRef.current && !asking && mic === 'idle') resumeLesson()
    } else if (play.current.playing) narrate(lessonRef.current.cards[play.current.idx].narration)
  }

  /* ---------- 生成新课件 ---------- */
  function cancelGeneration() {
    const active = streamRef.current
    if (!active) return
    active.abort()
    streamRef.current = null
    setGenning(false)
    setWaiting(false)
    if (!showNew) setNotice('已停止生成。已有段落仍可播放，未自动保存。')
  }

  async function generate() {
    const topic = draft.trim()
    if (!topic || streamRef.current || imgBusy) return
    const controller = new AbortController()
    streamRef.current = controller
    const id = 'gen-' + Date.now()
    setGenning(true)
    setGenErr('')
    setGenProg({ cards: 0, chars: 0, hint: '正在连接' })
    thinkRef.current = ''
    setGenThink('')
    setGenThinkLen(0)
    setThinkOpen(false)
    play.current.playing = false
    wasPlayingRef.current = false
    pauseAll()
    let staged: Lesson | null = null
    let finished = false
    try {
      const res = await fetch('/api/lesson/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: topic, subject: 'math', mode, search: useSearch }),
        signal: controller.signal,
      })
      for await (const evt of readEvents(res)) {
        if (controller.signal.aborted) return
        if (evt.type === 'progress') {
          setGenProg({ cards: evt.cards ?? 0, chars: evt.chars ?? 0, hint: evt.hint ?? '' })
        } else if (evt.type === 'think') {
          thinkRef.current = evt.text ?? ''
          setGenThink(evt.text ?? '')
          setGenThinkLen(evt.len ?? evt.text?.length ?? 0)
        } else if (evt.type === 'card') {
          assertPlayable(evt.card)
          if (!staged) {
            if (evt.index !== 0) throw new Error('缺少第一段板书')
            staged = { id, title: evt.title, subject: 'math', cards: [evt.card], local: evt.local }
            replaceLesson(staged, true)
            setPartial(true)
            setShowNew(false)
          } else {
            if (evt.index !== staged.cards.length) throw new Error('课件段落顺序不正确')
            staged = { ...lessonRef.current, cards: [...lessonRef.current.cards, evt.card] }
            lessonRef.current = staged
            setLesson(staged)
            setWaiting(false)
            if (ttsOnRef.current && !staged.local && evt.index === play.current.idx + 1) {
              prefetch(evt.card.narration)
            }
          }
        } else if (evt.type === 'done') {
          if (!evt.lesson?.cards?.length) throw new Error('未生成有效课件')
          if (staged && staged.cards.length !== evt.lesson.cards.length) throw new Error('段落不完整')
          const complete = staged ?? normalizeLesson({ ...evt.lesson, id })
          if (!staged) replaceLesson(complete, true)
          finished = true
          setPartial(false)
          setShowNew(false)
          setLastThink(thinkRef.current)
          setDraft('')
          setImgPreview('')
          if (genSave) void saveGenerated(complete, topic)
          break
        }
      }
      if (!finished && !controller.signal.aborted) throw new Error('连接中断，课件还没生成完')
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : '生成失败'
      if (staged) setNotice(message + '。已有段落可播放，未自动保存。')
      else setGenErr(message)
    } finally {
      if (streamRef.current === controller) {
        streamRef.current = null
        setGenning(false)
        setWaiting(false)
      }
    }
  }

  async function saveGenerated(value: Lesson, topic: string) {
    try {
      const result = await fetch('/api/lessons', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lesson: value, source: topic }),
      })
      if (!result.ok || !(await result.json()).ok) throw new Error()
      await refreshLessons()
    } catch {
      if (lessonRef.current.id === value.id) setNotice('课件保存失败，请先导出长图。')
    }
  }

  /* ---------- 长按说话 ---------- */
  function interruptLesson() {
    if (play.current.playing) wasPlayingRef.current = true
    play.current.playing = false
    pauseAll()
    bump()
  }

  function resumeLesson(restartAudio = false) {
    if (!wasPlayingRef.current) return
    wasPlayingRef.current = false
    play.current.playing = true
    if (restartAudio) speakPending.current = false
    else resumeAll()
    bump()
  }

  async function startTalk() {
    if (asrRef.current || questionRef.current || micHint || exporting || (tab === 'quiz' && (!quiz || quizResult))) return
    interruptLesson()
    setMicError('')
    setHeard('')
    setMic('connecting')
    const asr = new MicAsr()
    asrRef.current = asr
    const fail = (message: string) => {
      if (asrRef.current !== asr) return
      asrRef.current = null
      asr.close()
      setMicError(message)
      setMic('idle')
      resumeLesson()
    }
    try {
      await asr.start({
        onPartial: setHeard, onFinal: setHeard,
        onStatus: (s) => { if (s === 'listening' && asrRef.current === asr) setMic('listening') },
        onError: fail,
      })
    } catch (error) {
      fail(error instanceof Error ? error.message : '麦克风暂不可用')
    }
  }

  async function endTalk() {
    const asr = asrRef.current
    if (!asr || stopping.current) return
    if (mic !== 'listening') {
      asrRef.current = null
      asr.close()
      setMic('idle')
      resumeLesson()
      return
    }
    stopping.current = true
    setMic('thinking')
    let text = ''
    try { text = (await asr.stop()).trim() } catch { setMicError('语音识别失败，请重试') }
    if (asrRef.current !== asr) return
    asrRef.current = null
    stopping.current = false
    setMic('idle')
    if (!text) {
      setMicError('没有听清，请重试或打字输入')
      resumeLesson()
      return
    }
    setHeard(text)
    if (tab === 'quiz') {
      setQuizInput(prev => (prev ? prev + ' ' : '') + text)
      resumeLesson()
    } else {
      void askQuestion(text)
    }
  }

  async function askQuestion(input: string) {
    const q = input.trim()
    if (!q || questionRef.current || asrRef.current || exporting) return
    interruptLesson()
    const controller = new AbortController()
    questionRef.current = controller
    const current = lessonRef.current
    const card = current.cards[play.current.idx]
    const hasDrawing = !(inkRef.current?.isEmpty() ?? true)
    const board = card.items.map(item => {
      if (item.type === 'text') return item.text
      if (item.type === 'formula') return item.tex
      if (item.type === 'fn') return 'y=' + item.expr
      if (item.type === 'steps') return item.lines.join('，')
      return ''
    }).filter(Boolean).join(' · ').slice(0, 500)
    setAsking(true)
    setQuestion('')
    setQa(prev => [...prev, { q, a: '正在解答…' }])
    let reading = false
    try {
      const image = hasDrawing ? await snapStage() : null
      if (hasDrawing && !image) throw new Error('无法截取板书，请重新标注或清空笔迹。')
      const res = await fetch('/api/ask', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q, lessonId: current.id, cardId: card.id,
          cardText: [current.title, card.narration, board].join(' / '), subject: current.subject,
          image: image ?? undefined, history: qa.filter(row => !row.failed).slice(-3),
        }),
      })
      const data = await res.json()
      if (controller.signal.aborted) return
      if (!res.ok || data.error || !data.answer) throw new Error(data.answer || data.error || '暂时无法回答')
      const answer = String(data.answer)
      setQa(prev => [...prev.slice(0, -1), { q, a: answer }])
      if (ttsOnRef.current && !play.current.playing) {
        speakPending.current = false
        reading = true
        void say(answer, { local: current.local, onEnd: () => resumeLesson(true) })
      }
    } catch (e) {
      if (controller.signal.aborted) return
      const a = e instanceof Error ? e.message : '提问失败，请重试'
      setQa(prev => [...prev.slice(0, -1), { q, a, failed: true }])
      setQuestion(prev => prev || q)
    } finally {
      if (questionRef.current === controller) {
        questionRef.current = null
        setAsking(false)
        if (!reading) resumeLesson()
      }
    }
  }

  /* ---------- 调试钩子（截图验证 / 自动化测试用） ---------- */
  useEffect(() => {
    ;(window as any).__jt = {
      seekGlobal,
      gotoCard,
      setPlaying: (v: boolean) => {
        play.current.playing = v
        bump()
      },
      getState: () => ({ ...play.current }),
      snapshot: () => snapStage(),
      ask: (t: string) => askQuestion(t),
      setTab: (t: 'ask' | 'quiz') => {
        setTab(t)
        if (t === 'quiz') void refreshStats()
      },
      setQuizPanel: (v: boolean) => {
        if (!v) {
          setQuiz(null)
          setQuizResult(null)
        }
      },
      newQuiz: (lv: number) => newQuiz(lv),
      startDraw: () => setDrawMode(true),
      stopDraw: () => setDrawMode(false),
      switchTo: (i: number) => switchLesson(DEMO_LESSONS[i]),
      ink: () => inkRef.current,
      setDraw: (v: boolean) => setDrawMode(v),
      setLesson: switchLesson,
      axesInfo: () => {
        const card = lessonRef.current.cards[play.current.idx]
        const ax = card.items.find((i) => i.type === 'axes') as any
        if (!ax) return null
        const m = makeMapper(ax)
        return {
          cardId: card.id,
          decl: { x: ax.x, y: ax.y, w: ax.w, h: ax.h, xRange: ax.xRange, yRange: ax.yRange },
          sx: m.sx,
          sy: m.sy,
          box: m.box,
        }
      },
    }
  })

  /* ---------- 生成计时（让进度条一直在动） ---------- */
  useEffect(() => {
    if (!genning) return
    const t0 = Date.now()
    setGenElapsed(0)
    const iv = window.setInterval(() => setGenElapsed((Date.now() - t0) / 1000), 200)
    return () => window.clearInterval(iv)
  }, [genning])

  /* ---------- 全屏 ---------- */
  async function toggleFull() {
    const el = stageBoxRef.current
    if (!el) return
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch (e) {
      console.warn('全屏失败', e)
    }
  }

  useEffect(() => {
    const onChange = () => setIsFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  /* ---------- 截图（把板书和手写合成一张图） ---------- */
  async function snapStage(): Promise<string | null> {
    const el = stageBoxRef.current
    if (!el) return null
    try {
      const { toPng } = await import('html-to-image')
      return await toPng(el, {
        pixelRatio: 1.2,
        backgroundColor: '#FBFAF7',
        cacheBust: true,
        filter: (node) => {
          const n = node as HTMLElement
          if (!n || !n.classList) return true
          return (
            !n.classList.contains('ink-bar') &&
            !n.classList.contains('start-cover') &&
            !n.classList.contains('fs-btn')
          )
        },
      })
    } catch (e) {
      console.warn('截图失败', e)
      return null
    }
  }

  /* ---------- 密钥设置 ---------- */
  async function openCfg() {
    setShowCfg(true)
    setCfgMsg('')
    setKeyInput('')
    setClearKey(false)
    try {
      const r = await fetch('/api/config')
      const d = await r.json()
      setCfg(d)
      setBaseUrlInput(d.base_url ?? '')
      setModelInput(d.model ?? '')
    } catch {
      setCfgMsg('连不上后端，先确认后端窗口没关')
    }
  }

  async function testCfg() {
    if (clearKey || keyInput.trim() || cfg?.base_url !== baseUrlInput.trim() || cfg?.model !== modelInput.trim()) {
      setCfgMsg('请先保存更改，再测试连接。')
      return
    }
    setCfgSaving(true)
    setCfgMsg('正在连接…')
    try {
      const r = await fetch('/api/config/test', { method: 'POST' })
      const d = await r.json()
      setCfgMsg((d.ok ? '✓ ' : '✕ ') + d.detail)
    } catch (e: any) {
      setCfgMsg('测试失败：' + (e?.message ?? e))
    } finally {
      setCfgSaving(false)
    }
  }

  async function saveCfg() {
    if (!baseUrlInput.trim() || !modelInput.trim()) {
      setCfgMsg('请填写接口地址和模型名')
      return
    }
    setCfgSaving(true)
    setCfgMsg('')
    try {
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: keyInput.trim() || undefined,
          clear_key: clearKey,
          base_url: baseUrlInput.trim() || undefined,
          model: modelInput.trim() || undefined,
        }),
      })
      const d = await r.json()
      if (d.ok) {
        setCfg(d)
        setBaseUrlInput(d.base_url)
        setModelInput(d.model)
        setKeyInput('')
        setClearKey(false)
        setCfgMsg(d.llm_ready ? '已保存，可以测试连接' : '已保存，请为当前接口配置密钥')
      } else {
        setCfgMsg(d.error ?? '保存失败')
      }
    } catch (e: any) {
      setCfgMsg('保存失败：' + (e?.message ?? e))
    } finally {
      setCfgSaving(false)
    }
  }

  /* ---------- 练习 ---------- */
  function quizTopic() {
    const card = lessonRef.current.cards[play.current.idx]
    return `${lessonRef.current.title} —— ${card.title ?? card.narration.slice(0, 24)}`
  }

  async function newQuiz(level: number) {
    if (quizLoading) return
    const original = lessonRef.current.cards[0]
    quizSource.current = quizTopic()
    quizCard.current = play.current.idx
    setQuiz(null)
    setQuizError('')
    setQuizLoading(true)
    setQuizResult(null)
    setQuizInput('')
    setHeard('')
    try {
      const res = await fetch('/api/quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: quizSource.current, level, source: '' }),
      })
      const data = await res.json()
      if (lessonRef.current.cards[0] !== original) return
      if (!data.q || data.answer == null) {
        setQuizError(data.error ?? '出题失败了，再点一次')
        return
      }
      setQuiz(data)
      setQuizCount((n) => n + 1)
      setQuizLevel(level)
      // 题目念出来，省眼睛
      if (ttsOnRef.current && !play.current.playing) void say(data.q)
    } catch (e: any) {
      if (lessonRef.current.cards[0] === original) setQuizError('连不上后端：' + (e?.message ?? e))
    } finally {
      if (lessonRef.current.cards[0] === original) setQuizLoading(false)
    }
  }

  async function submitQuiz() {
    if (!quiz || !quizInput.trim() || quizLoading || quizResult) return
    const original = lessonRef.current.cards[0]
    setQuizError('')
    setQuizLoading(true)
    try {
      const res = await fetch('/api/quiz/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: quiz.q, standard: quiz.answer, user: quizInput }),
      })
      const data = await res.json()
      if (lessonRef.current.cards[0] !== original) return
      if (!res.ok || typeof data.correct !== 'boolean') {
        setQuizError(data.error || '没有收到批改结果，请重试。')
        return
      }
      setQuizResult({ correct: data.correct, feedback: data.feedback ?? '' })
      if (ttsOnRef.current && !play.current.playing) void say(data.feedback ?? '')
      // 自动记录学情
      void fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: quizSource.current,
          question: quiz.q,
          user: quizInput,
          correct: !!data.correct,
          level: quiz.level,
        }),
      })
        .then(() => refreshStats())
        .catch(() => {})
    } catch (e: any) {
      if (lessonRef.current.cards[0] === original) setQuizError('批改失败：' + (e?.message ?? e))
    } finally {
      if (lessonRef.current.cards[0] === original) setQuizLoading(false)
    }
  }

  /* ---------- 导出长图 ---------- */
  async function exportLongImage() {
    if (exporting || genning) return
    const cards = lessonRef.current.cards
    if (!cards.length) return

    setExporting(true)
    setPickerOpen(false)
    const saved = { ...play.current }
    play.current.playing = false
    pauseAll()

    try {
      const shots: HTMLImageElement[] = []

      for (let i = 0; i < cards.length; i++) {
        const card = cards[i]
        setExportStep(`正在导出 ${i + 1}/${cards.length}`)
        // 挑"内容基本都浮现了"的那一帧
        const t = Math.max(0, Math.min(card.duration - 0.05, card.duration * 0.92))
        play.current.idx = i
        play.current.t = t
        bump()
        stageRef.current?.render(card, t)
        await new Promise((r) => setTimeout(r, 160))

        const dataUrl = await snapStage()
        if (!dataUrl) continue
        const img = await loadImage(dataUrl)
        shots.push(img)
      }

      if (!shots.length) throw new Error('一张都没截到')

      setExportStep('正在拼图')
      const PAD = 44
      const GAP = 20
      const HEAD = 132
      const W = shots[0].width + PAD * 2
      const bodyH = shots.reduce((sum, im) => sum + im.height + GAP, 0) - GAP
      const H = HEAD + bodyH + PAD

      const cv = document.createElement('canvas')
      cv.width = W
      cv.height = H
      const ctx = cv.getContext('2d')
      if (!ctx) throw new Error('画布不可用')

      ctx.fillStyle = '#FBFAF7'
      ctx.fillRect(0, 0, W, H)

      // 顶部标题区
      const title = lessonRef.current.title || '讲透'
      ctx.fillStyle = '#1F1E1D'
      ctx.font = `600 ${Math.round(W * 0.028)}px "Microsoft YaHei", "PingFang SC", sans-serif`
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      ctx.fillText(title, PAD, 66)

      const sub =
        (lessonRef.current.grade ? lessonRef.current.grade + ' · ' : '') +
        `${cards.length} 段讲解 · 讲透`
      ctx.fillStyle = '#8A8782'
      ctx.font = `400 ${Math.round(W * 0.017)}px "Microsoft YaHei", "PingFang SC", sans-serif`
      ctx.fillText(sub, PAD, 100)

      // 分隔线
      ctx.strokeStyle = '#E7E4DC'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(PAD, HEAD - 18)
      ctx.lineTo(W - PAD, HEAD - 18)
      ctx.stroke()

      let y = HEAD
      for (const im of shots) {
        ctx.drawImage(im, PAD, y, im.width, im.height)
        y += im.height + GAP
      }

      // 底部水印
      ctx.fillStyle = '#B4B2A9'
      ctx.font = `400 ${Math.round(W * 0.015)}px "Microsoft YaHei", sans-serif`
      ctx.textAlign = 'right'
      ctx.fillText('讲透 · AI 一对一老师', W - PAD, H - 16)

      const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/png'))
      if (!blob) throw new Error('生成图片失败')

      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const stamp = new Date()
      const pad2 = (n: number) => String(n).padStart(2, '0')
      a.href = url
      a.download = `${title}-${stamp.getFullYear()}${pad2(stamp.getMonth() + 1)}${pad2(stamp.getDate())}.png`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
    } catch (e: any) {
      console.warn('导出失败', e)
      setNotice('导出失败：' + (e?.message ?? e))
    } finally {
      play.current.idx = saved.idx
      play.current.t = saved.t
      play.current.playing = saved.playing
      if (saved.playing) resumeAll()
      stageRef.current?.render(
        lessonRef.current.cards[saved.idx],
        saved.t
      )
      bump()
      setExporting(false)
      setExportStep('')
    }
  }

  /* ---------- 提示词编辑 ---------- */
  async function loadPrompts() {
    try {
      const r = await fetch('/api/prompts')
      const d = await r.json()
      setPrompts(d)
      setTeacherDraft(d.teacher?.current ?? '')
      setLessonDraft(d.lesson?.current ?? '')
      return d
    } catch {
      setPromptMsg('读不到提示词，后端可能没起来')
      return null
    }
  }

  async function openPrompts() {
    setPromptMsg('')
    setShowPrompts(true)
    await loadPrompts()
  }

  async function savePrompts() {
    setPromptSaving(true)
    setPromptMsg('')
    try {
      // 只有和默认不一样才存成自定义，否则提交空串让它保持默认
      const eqDefault = (draft: string, def: string) =>
        draft.trim() === (def ?? '').trim()
      const payload = {
        teacher: eqDefault(teacherDraft, prompts?.teacher?.default)
          ? ''
          : teacherDraft,
        lesson: eqDefault(lessonDraft, prompts?.lesson?.default) ? '' : lessonDraft,
      }
      const response = await fetch('/api/prompts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) throw new Error('服务未保存，请重试')
      await loadPrompts()
      setPromptMsg('存好了，下次生成就按这个来')
    } catch (e: any) {
      setPromptMsg('保存失败：' + (e?.message ?? e))
    } finally {
      setPromptSaving(false)
    }
  }

  async function resetPrompt(which: 'teacher' | 'lesson') {
    try {
      await fetch(`/api/prompts/${which}`, { method: 'DELETE' })
      const d = await loadPrompts()
      if (d) setPromptMsg(which === 'teacher' ? '讲课人设已恢复默认' : '剧本规则已恢复默认')
    } catch {
      setPromptMsg('恢复失败')
    }
  }

  /* ---------- 学情 ---------- */
  async function refreshStats() {
    try {
      const r = await fetch('/api/progress')
      setStats(await r.json())
    } catch {
      setStats(null)
    }
  }

  /* ---------- 拍题：图片压缩 + 识别 ---------- */
  async function compressImage(file: File): Promise<string> {
    const url = URL.createObjectURL(file)
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image()
        i.onload = () => res(i)
        i.onerror = rej
        i.src = url
      })
      const maxW = 1400
      const k = Math.min(1, maxW / (img.width || maxW))
      const cv = document.createElement('canvas')
      cv.width = Math.round(img.width * k)
      cv.height = Math.round(img.height * k)
      const ctx = cv.getContext('2d')
      if (!ctx) throw new Error('画布不可用')
      ctx.drawImage(img, 0, 0, cv.width, cv.height)
      return cv.toDataURL('image/jpeg', 0.85)
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  async function handleImage(file: File) {
    if (imgBusy || genning) return
    if (!file.type.startsWith('image/')) {
      setGenErr('这个不是图片')
      return
    }
    setImgBusy(true)
    setGenErr('')
    try {
      const dataUrl = await compressImage(file)
      setImgPreview(dataUrl)
      const r = await fetch('/api/vision/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl }),
      })
      const d = await r.json()
      if (d.text) {
        setDraft((prev) => (prev ? prev + '\n' + d.text : d.text))
      } else if (d.error) {
        setGenErr('认不出这张图：' + d.error)
      }
    } catch (e: any) {
      setGenErr('处理图片失败：' + (e?.message ?? e))
    } finally {
      setImgBusy(false)
    }
  }

  /* ---------- 课件库 ---------- */
  async function refreshLessons() {
    try {
      const r = await fetch('/api/lessons')
      const d = await r.json()
      setMyLessons(d.lessons ?? [])
    } catch {
      setMyLessons([])
    }
  }

  async function openSaved(fileId: string) {
    try {
      const r = await fetch(`/api/lessons/${fileId}`)
      const d = await r.json()
      if (!d.lesson?.cards?.length) throw new Error()
      switchLesson(normalizeLesson(d.lesson as Lesson))
    } catch (e) {
      setNotice('打开课件失败，请检查文件是否完整。')
    }
  }

  async function removeSaved(fileId: string, e: React.MouseEvent) {
    e.stopPropagation()
    if (!window.confirm('删除这份已保存的课件？')) return
    try {
      await fetch(`/api/lessons/${fileId}`, { method: 'DELETE' })
      await refreshLessons()
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    if (pickerOpen) void refreshLessons()
  }, [pickerOpen])

  /* ---------- 点空白处收起课件列表 ---------- */
  useEffect(() => {
    if (!pickerOpen) return
    const close = () => setPickerOpen(false)
    const t = window.setTimeout(() => document.addEventListener('click', close), 0)
    return () => {
      window.clearTimeout(t)
      document.removeEventListener('click', close)
    }
  }, [pickerOpen])

  /* ---------- 键盘 ---------- */
  useEffect(() => {
    const isTyping = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (!t) return false
      return t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping(e) || showCfg || showNew || showPrompts || exporting || e.ctrlKey || e.metaKey || e.altKey) return

      if (e.code === 'Space') {
        if (e.repeat) return
        e.preventDefault()
        togglePlay()
        return
      }
      if (e.code === 'ArrowLeft') {
        e.preventDefault()
        seekGlobal(Math.max(0, globalT - 5))
        return
      }
      if (e.code === 'ArrowRight') {
        e.preventDefault()
        seekGlobal(Math.min(totalDur, globalT + 5))
        return
      }
      // F = 全屏
      if (e.code === 'KeyF') {
        e.preventDefault()
        void toggleFull()
        return
      }
      // R = 说话
      if (e.code === 'KeyR') {
        e.preventDefault()
        if (e.repeat) return
        if (pttMode === 'hold') {
          void startTalk()
        } else if (mic === 'idle') {
          void startTalk()
        } else if (mic === 'listening') {
          void endTalk()
        }
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyR' && pttMode === 'hold') {
        void endTalk()
      }
    }

    // 切走窗口时别让录音一直挂着
    const onBlur = () => {
      if (asrRef.current) void endTalk()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  })

  const cur = lessonRef.current.cards[play.current.idx]
  const pct = (globalT / totalDur) * 100
  // 真实字数进度和时间兜底取大的那个，免得卡住不动
  const genPct = Math.min(94, Math.max((genProg.chars / 4800) * 100, (genElapsed / 32) * 100))

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <div className="logo" />
          <div className="picker-wrap">
            <button
              className="title-btn" disabled={exporting}
              onClick={(e) => {
                e.stopPropagation()
                setPickerOpen((v) => !v)
              }}
            >
              <span className="lesson-title">{lesson.title}</span>
              <span className={`caret ${pickerOpen ? 'up' : ''}`}>
                <svg viewBox="0 0 12 12" width="10" height="10">
                  <path d="M2 4.5L6 8.5L10 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>
            <div className="lesson-meta">
              {lesson.grade ? lesson.grade + ' · ' : ''}第 {play.current.idx + 1} /{' '}
              {lessonRef.current.cards.length} 段
              {DEMO_LESSONS.includes(lesson) && <span className="demo-tag">示例</span>}
              {lesson.local && <span className="demo-tag">本地验算</span>}
              {partial && !genning && <span className="demo-tag">未完成</span>}
            </div>

            {pickerOpen && (
              <div className="picker-menu" onClick={(e) => e.stopPropagation()}>
                {myLessons.length > 0 && (
                  <>
                    <div className="picker-head">我生成的（{myLessons.length}）</div>
                    {myLessons.map((m) => (
                      <div className="pi-row" key={m.fileId}>
                        <button className="picker-item" onClick={() => openSaved(m.fileId)}>
                          <div className="pi-title">{m.title}</div>
                          <div className="pi-sub">
                            {m.grade ? m.grade + ' · ' : ''}
                            {m.cardCount} 段 · {fmtDate(m.createdAt)}
                          </div>
                        </button>
                        <button
                          className="pi-del"
                          title="删除"
                          onClick={(e) => removeSaved(m.fileId, e)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </>
                )}

                <div className="picker-head">内置示例（手写内容，非 AI 生成）</div>
                {DEMO_LESSONS.map((l) => (
                  <button
                    key={l.id}
                    className={`picker-item ${l.id === lesson.id ? 'on' : ''}`}
                    onClick={() => switchLesson(l)}
                  >
                    <div className="pi-title">{l.title}</div>
                    <div className="pi-sub">
                      {l.grade ?? ''} · {l.cards.length} 段
                    </div>
                  </button>
                ))}

                <div className="picker-foot">
                  点「＋新课件」输入题目。保存过的讲解可直接回放。
                </div>

                <button
                  className="export-btn"
                  onClick={() => void exportLongImage()}
                  disabled={exporting || genning}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14">
                    <path
                      d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {exporting ? exportStep || '导出中…' : '导出成长图'}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="topbar-right">
          <button
            className={drawMode ? 'chip on' : 'chip'}
            onClick={() => setDrawMode((v) => !v)}
            title="在画面上手写标注，画完可以直接问"
          >
            <svg viewBox="0 0 24 24" width="13" height="13" style={{ verticalAlign: -2, marginRight: 4 }}>
              <path d="M4 20l4-1L19 8l-3-3L5 16l-1 4z" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
            </svg>
            标注
          </button>
          <button className="chip" onClick={openCfg} title="设置大模型密钥">
            ⚙ 设置
          </button>
          <button
            className="chip" disabled={genning || exporting}
            onClick={() => {
              setGenErr('')
              setImgPreview('')
              setShowNew(true)
            }}
          >
            ＋ 新课件
          </button>
          <button className={`chip ${ttsOn ? 'on' : ''}`} onClick={toggleTts}>
            {ttsOn ? '语音讲解 · 开' : '语音讲解 · 关'}
          </button>
        </div>
      </header>

      {notice && <div className="lesson-notice" role="status">
        <span>{notice}</span>
        <button onClick={() => setNotice('')} aria-label="关闭提示">×</button>
      </div>}
      <main className="main">
        <div className="stage-col">
          <div className={drawMode ? 'stage-box drawing' : 'stage-box'} ref={stageBoxRef}>
            <Stage ref={stageRef} card={cur} />
            <InkLayer
              ref={inkRef}
              enabled={drawMode}
              tool={inkTool}
              color={inkColor}
              width={3}
              onInkChange={setHasInk}
            />

            <button
              className="fs-btn"
              onClick={toggleFull}
              title={isFull ? '退出全屏 (F)' : '全屏 (F)'}
            >
              {isFull ? (
                <svg viewBox="0 0 24 24" width="16" height="16">
                  <path
                    d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16">
                  <path
                    d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>

            {drawMode && (
              <div className="ink-bar">
                <button
                  className={inkTool === 'pen' ? 'ink-tool on' : 'ink-tool'}
                  title="钢笔"
                  onClick={() => setInkTool('pen')}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17">
                    <path d="M4 20l4-1L19 8l-3-3L5 16l-1 4z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  </svg>
                </button>
                <button
                  className={inkTool === 'marker' ? 'ink-tool on' : 'ink-tool'}
                  title="荧光笔"
                  onClick={() => setInkTool('marker')}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17">
                    <path d="M5 19h5l9-9-3-3-9 9v3z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  </svg>
                </button>
                <button
                  className={inkTool === 'eraser' ? 'ink-tool on' : 'ink-tool'}
                  title="橡皮"
                  onClick={() => setInkTool('eraser')}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17">
                    <path d="M8 19h9M15 6l-8 8 4 4 8-8-4-4z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  </svg>
                </button>

                <span className="ink-sep" />

                {['#E24B4A', '#2F6FED', '#3B6D11', '#1F1E1D'].map((c) => (
                  <button
                    key={c}
                    className={inkColor === c ? 'ink-color on' : 'ink-color'}
                    style={{ background: c }}
                    onClick={() => {
                      setInkColor(c)
                      if (inkTool === 'eraser') setInkTool('pen')
                    }}
                  />
                ))}

                <span className="ink-sep" />

                <button className="ink-tool" title="撤销" onClick={() => inkRef.current?.undo()}>
                  <svg viewBox="0 0 24 24" width="17" height="17">
                    <path d="M9 8H5V4M5 8a8 8 0 1 1 1.8 8.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                <button className="ink-tool" title="清空" onClick={() => inkRef.current?.clear()}>
                  <svg viewBox="0 0 24 24" width="17" height="17">
                    <path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
                  </svg>
                </button>

                <button className="ink-done" onClick={() => setDrawMode(false)}>
                  完成
                </button>
              </div>
            )}

            {!started && (
              <div className="start-cover">
                <button className="start-btn" disabled={exporting} onClick={startFromCover} aria-label="开始讲解">
                  <svg viewBox="0 0 24 24" width="30" height="30">
                    <path d="M8 5.5l11 6.5-11 6.5z" fill="currentColor" />
                  </svg>
                </button>
                <div className="start-title">{lesson.title}</div>
                <div className="start-sub">
                  {lesson.grade ? lesson.grade + ' · ' : ''}点一下开始讲
                </div>
              </div>
            )}
          </div>

          {genning && !showNew && (
            <div className="live-bar" role="status">
              <span>{waiting ? '下一段正在准备中…' : '正在备课 · 已就绪 ' + lesson.cards.length + ' 段'}</span>
              <button onClick={cancelGeneration}>停止生成</button>
            </div>
          )}
          {exporting && <div className="live-bar" role="status">{exportStep}</div>}
          <div className="subtitle">
            <span className="subtitle-dot" />
            {subtitle || cur.narration}
          </div>

          <div className="controls">
            <button className="icon-btn" onClick={() => gotoCard(-1)} title="上一段">
              <svg viewBox="0 0 24 24" width="18" height="18">
                <path d="M6 5v14M20 5l-9 7 9 7z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
              </svg>
            </button>

            <button className="play-btn" onClick={togglePlay}
                    aria-label={play.current.playing ? '暂停' : '播放'}>
              {play.current.playing ? (
                <svg viewBox="0 0 24 24" width="20" height="20">
                  <rect x="7" y="5" width="3.6" height="14" rx="1" fill="currentColor" />
                  <rect x="13.4" y="5" width="3.6" height="14" rx="1" fill="currentColor" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="20" height="20">
                  <path d="M8 5.5l11 6.5-11 6.5z" fill="currentColor" />
                </svg>
              )}
            </button>

            <button className="icon-btn" onClick={() => gotoCard(1)} title="下一段">
              <svg viewBox="0 0 24 24" width="18" height="18">
                <path d="M18 5v14M4 5l9 7-9 7z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
              </svg>
            </button>

            <div
              className="scrub"
              onPointerDown={(e) => {
                const el = e.currentTarget
                el.setPointerCapture(e.pointerId)
                const move = (clientX: number) => {
                  const r = el.getBoundingClientRect()
                  const k = Math.max(0, Math.min(1, (clientX - r.left) / r.width))
                  seekGlobal(k * totalDur)
                }
                move(e.clientX)
                const onMove = (ev: PointerEvent) => move(ev.clientX)
                el.addEventListener('pointermove', onMove)
                el.addEventListener(
                  'lostpointercapture',
                  () => el.removeEventListener('pointermove', onMove),
                  { once: true }
                )
              }}
            >
              <div className="scrub-track">
                <div className="scrub-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="scrub-knob" style={{ left: `${pct}%` }} />
            </div>

            <div className="clock">
              {fmt(globalT)} / {fmt(totalDur)}
            </div>
          </div>
        </div>

        <aside className="side">
          <div className="side-tabs">
            <button className={tab === 'ask' ? 'on' : ''} onClick={() => setTab('ask')}>
              问老师
            </button>
            <button
              className={tab === 'quiz' ? 'on' : ''}
              onClick={() => {
                setTab('quiz')
                void refreshStats()
              }}
            >
              练一练
            </button>
          </div>

          {hasInk && <div className="qa-hint">你画的内容会一起发给老师</div>}

          {tab === 'ask' ? (
            <div className="qa-list" ref={qaBox} aria-live="polite">
              {qa.length === 0 && (
                <div className="qa-empty">
                  哪一步没跟上？可以直接打字问，<br />
                  也可以在板书上圈出想问的地方。
                </div>
              )}
              {qa.map((item, i) => (
                <div className="qa-item" key={i}>
                  <div className="qa-q">{item.q}</div>
                  <div className={item.failed ? "qa-a failed" : "qa-a"}>{item.a}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="quiz-panel">
              {quizError && <div className="modal-err" role="alert">{quizError}</div>}
              {!quiz ? (
                <div className="quiz-start">
                  <div className="quiz-start-title">练两道？</div>
                  <div className="quiz-start-sub">
                    按现在这段的知识点出题。做错了能倒回去重听那一段。
                  </div>

                  {stats && stats.total > 0 && (
                    <div className="stat-box">
                      <div className="stat-line">
                        做过 <b>{stats.total}</b> 题 · 对 <b>{stats.correct}</b> 题 ·{' '}
                        <b className={stats.rate >= 0.6 ? 'ok' : 'no'}>
                          {Math.round(stats.rate * 100)}%
                        </b>
                      </div>
                      {stats.weakTopics?.length > 0 && (
                        <div className="stat-weak">
                          有点弱：{stats.weakTopics.join('、')}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="quiz-levels">
                    {LEVEL_NAMES.map((n, i) => (
                      <button
                        key={n}
                        className={`lv ${quizLevel === i + 1 ? 'on' : ''}`}
                        onClick={() => setQuizLevel(i + 1)}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <button
                    className="btn-primary quiz-go"
                    onClick={() => newQuiz(quizLevel)}
                    disabled={quizLoading}
                  >
                    {quizLoading ? '出题中…' : '开始'}
                  </button>
                </div>
              ) : (
                <>
                  <div className="quiz-meta">
                    第 {quizCount} 题 · {LEVEL_NAMES[quiz.level - 1] ?? ''}
                  </div>
                  <div className="quiz-q">{quiz.q}</div>
                  <textarea
                    className="quiz-input"
                    disabled={quizLoading || !!quizResult}
                    value={quizInput}
                    onChange={(e) => setQuizInput(e.target.value)}
                    placeholder={micHint ? '写下你的答案' : '写答案，或者按住下面的话筒说'}
                    rows={3}
                  />
                  {quizResult && (
                    <div className={`quiz-fb ${quizResult.correct ? 'ok' : 'no'}`}>
                      {quizResult.correct ? '✓ ' : '✕ '}
                      {quizResult.feedback}
                    </div>
                  )}
                  {quizResult && !quizResult.correct && (
                    <>
                      {quiz.solution && <div className="quiz-sol">{quiz.solution}</div>}
                      <button className="btn-ghost" onClick={() => {
                        play.current.idx = quizCard.current
                        play.current.t = 0
                        startFromCover()
                      }}>重听出题这段</button>
                    </>
                  )}
                  <div className="quiz-actions">
                    {!quizResult ? (
                      <button
                        className="btn-primary"
                        onClick={submitQuiz}
                        disabled={quizLoading || !quizInput.trim()}
                      >
                        {quizLoading ? '批改中…' : '交答案'}
                      </button>
                    ) : (
                      <>
                        <button
                          className="btn-ghost"
                          onClick={() => newQuiz(quiz.level)}
                        >
                          再来一道
                        </button>
                        <button
                          className="btn-primary"
                          onClick={() => newQuiz(Math.min(4, quiz.level + 1))}
                        >
                          难一点
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {lastThink.trim() && (
            <div className="think-mini">
              <button
                className="think-mini-btn"
                onClick={() => setShowLastThink((v) => !v)}
              >
                <span className={'tri' + (showLastThink ? ' down' : '')}>▸</span>
                这节课是怎么备出来的
              </button>
              {showLastThink && <div className="think-mini-body">{lastThink}</div>}
            </div>
          )}

          {tab === 'ask' && (
            <form className="ask-input" onSubmit={e => { e.preventDefault(); void askQuestion(question) }}>
              <textarea
                rows={2} aria-label="输入问题" placeholder="输入问题，回车发送"
                value={question} onChange={e => setQuestion(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void askQuestion(question)
                  }
                }}
              />
              <button type="submit" aria-label="发送问题" title="发送问题"
                disabled={!question.trim() || asking || mic !== 'idle' || exporting}>
                {asking ? '…' : <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                  <path d="M9 15V3m-5 5 5-5 5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>}
              </button>
            </form>
          )}
          {micHint ? <div className="mic-note">{micHint}</div> : <div className="ptt-zone">
            {micError && <div role="alert" className="mic-note">{micError}</div>}
            {(mic === 'listening' || mic === 'thinking') && (
              <div className="heard">{heard || (tab === 'quiz' ? '在听你的答案…' : '在听…')}</div>
            )}
            <button
              aria-label="语音输入" disabled={asking || exporting}
              className={`ptt ${mic === 'listening' ? 'rec' : ''} ${mic === 'thinking' ? 'wait' : ''}`}
              onPointerDown={(e) => {
                e.preventDefault()
                if (pttMode === 'hold') {
                  void startTalk()
                } else if (mic === 'idle') {
                  void startTalk()
                } else if (mic === 'listening') {
                  void endTalk()
                }
              }}
              onPointerUp={(e) => {
                e.preventDefault()
                if (pttMode === 'hold') void endTalk()
              }}
              onPointerCancel={() => void endTalk()}
              onPointerLeave={() => { if (pttMode === 'hold') void endTalk() }}
            >
              <svg viewBox="0 0 24 24" width="26" height="26">
                <path
                  d="M12 3.5a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0v-6a3 3 0 0 1 3-3z"
                  fill="currentColor"
                />
                <path
                  d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <div className="ptt-hint">
              {mic === 'idle' &&
                (pttMode === 'hold'
                  ? tab === 'quiz'
                    ? '按住说答案，或按住 R'
                    : '按住说话，或按住 R'
                  : '点一下开始，或按 R')}
              {mic === 'connecting' && '连接中…'}
              {mic === 'listening' && (pttMode === 'hold' ? '松开发送' : '再点一下结束')}
              {mic === 'thinking' && '识别中…'}
            </div>
            <button
              className={`ptt-mode ${pttMode === 'toggle' ? 'on' : ''}`}
              onClick={() => {
                const next = pttMode === 'hold' ? 'toggle' : 'hold'
                setPttMode(next)
                try {
                  localStorage.setItem('jt-ptt-mode', next)
                } catch {
                  /* 隐私模式存不了，不影响用 */
                }
              }}
            >
              {pttMode === 'hold' ? '长按模式' : '点按模式'}
            </button>
          </div>}
        </aside>
      </main>

      {showCfg && (
        <div className="modal-mask" onPointerDown={() => !cfgSaving && setShowCfg(false)}>
          <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
            <div className="modal-title">接入大模型</div>
            <div className="modal-sub">
              配置保存在本机 .env 文件，保存后立即生效。更换接口地址会清空旧密钥。
            </div>

            <div className="preset-row">
              {PRESETS.map((p) => (
                <button
                  key={p.name}
                  className={`preset ${baseUrlInput === p.url ? 'on' : ''}`}
                  onClick={() => {
                    if (p.url !== baseUrlInput) setKeyInput('')
                    setBaseUrlInput(p.url)
                    setModelInput(p.model)
                    setCfgMsg(p.tip)
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>

            <label className="field">
              <span>接口地址</span>
              <input
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                spellCheck={false}
              />
            </label>

            <label className="field">
              <span>模型名</span>
              <input
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder="deepseek-chat"
                spellCheck={false}
              />
            </label>

            <label className="field">
              <span>API Key</span>
              <input
                type="password"
                value={keyInput}
                onChange={(e) => { setClearKey(false); setKeyInput(e.target.value) }}
                placeholder={
                  cfg?.key_hint ? `已配置（${cfg.key_hint}），要换就填新的` : '粘贴你的 key'
                }
                spellCheck={false}
              />
            </label>

            {cfg?.key_hint && (
              <label className="save-row">
                <input type="checkbox" checked={clearKey} onChange={e => {
                  setClearKey(e.target.checked)
                  if (e.target.checked) setKeyInput('')
                }}/>
                保存时移除原密钥
              </label>
            )}
            {cfg?.llm_ready && (
              <div className="field-hint">
                配置已就绪，可点击「测试连接」验证
              </div>
            )}

            <div className="field">
              <span>系统提示词</span>
              <button className="prompt-open" onClick={() => void openPrompts()}>
                完整编辑
                <span className="prompt-open-sub">答疑人设和完整板书规则可在这里修改</span>
              </button>
            </div>
            {cfgMsg && <div className="cfg-msg">{cfgMsg}</div>}

            <div className="modal-actions">
              <button className="btn-ghost" onClick={testCfg} disabled={cfgSaving}>
                测试连接
              </button>
              <button className="btn-ghost" onClick={() => setShowCfg(false)} disabled={cfgSaving}>
                关闭
              </button>
              <button className="btn-primary" onClick={saveCfg} disabled={cfgSaving}>
                {cfgSaving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showPrompts && (
        <div className="modal-mask" onPointerDown={() => !promptSaving && setShowPrompts(false)}>
          <div
            className="prompt-modal"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="prompt-head">
              <div>
                <div className="modal-title">系统提示词</div>
                <div className="modal-sub">
                  改了就整段替换默认那套。想还原点「恢复默认」。
                </div>
              </div>
              <button className="pm-x" onClick={() => setShowPrompts(false)}>
                ×
              </button>
            </div>

            <div className="prompt-tabs">
              <button
                className={promptTab === 'teacher' ? 'on' : ''}
                onClick={() => setPromptTab('teacher')}
              >
                讲课人设
                {prompts?.teacher?.isCustom && <i className="dot" />}
              </button>
              <button
                className={promptTab === 'lesson' ? 'on' : ''}
                onClick={() => setPromptTab('lesson')}
              >
                剧本规则
                {prompts?.lesson?.isCustom && <i className="dot" />}
              </button>
            </div>

            <div className="prompt-body">
              {promptTab === 'teacher' ? (
                <textarea
                  className="prompt-ta"
                  value={teacherDraft}
                  onChange={(e) => setTeacherDraft(e.target.value)}
                  spellCheck={false}
                />
              ) : (
                <textarea
                  className="prompt-ta"
                  value={lessonDraft}
                  onChange={(e) => setLessonDraft(e.target.value)}
                  spellCheck={false}
                />
              )}
            </div>

            <div className="prompt-foot">
              <div className="prompt-status">
                {prompts && (
                  <>
                    {promptTab === 'teacher'
                      ? prompts.teacher?.isCustom
                        ? '当前：你改过的版本'
                        : '当前：默认版本'
                      : prompts.lesson?.isCustom
                        ? '当前：你改过的版本'
                        : '当前：默认版本'}
                    <span className="prompt-count">
                      {(promptTab === 'teacher' ? teacherDraft : lessonDraft).length} 字
                    </span>
                  </>
                )}
                {promptMsg && <div className="prompt-msg">{promptMsg}</div>}
              </div>
              <div className="prompt-actions">
                <button
                  className="btn-ghost"
                  onClick={() => void resetPrompt(promptTab)}
                  disabled={promptSaving}
                >
                  恢复默认
                </button>
                <button
                  className="btn-primary"
                  onClick={() => void savePrompts()}
                  disabled={promptSaving}
                >
                  {promptSaving ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showNew && (
        <div className="modal-mask" onPointerDown={() => !genning && !imgBusy && setShowNew(false)}>
          <div
            className="modal"
            onPointerDown={(e) => e.stopPropagation()}
            onDragOver={(e) => {
              e.preventDefault()
            }}
            onDrop={(e) => {
              e.preventDefault()
              const f = e.dataTransfer.files?.[0]
              if (f) void handleImage(f)
            }}
            onPaste={(e) => {
              const item = Array.from(e.clipboardData.items).find((i) =>
                i.type.startsWith('image/')
              )
              const f = item?.getAsFile()
              if (f) {
                e.preventDefault()
                void handleImage(f)
              }
            }}
          >
            <div className="modal-title">要讲什么？</div>
            <div className="modal-sub">
              {mode === 'live' ? '首段就绪就开讲，后续板书边讲边生成。' : '适合复杂图形与自定义提示词，整份课件生成后开始播放。'}
            </div>
            {!genning && (
              <div className="mode-select" role="group" aria-label="讲解模式">
                <button aria-pressed={mode === 'live'} onClick={() => setMode('live')}>实时讲解</button>
                <button aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完整板书</button>
              </div>
            )}
            {genning ? (
              <div className="gen-panel">
                <div className="gen-bar">
                  <div
                    className={
                      genProg.chars === 0 ? 'gen-fill thinking' : 'gen-fill'
                    }
                    style={genProg.chars === 0 ? undefined : { width: genPct + '%' }}
                  />
                </div>
                <div className="gen-row">
                  <span className="gen-hint">
                    {genProg.hint || (genProg.chars === 0 ? '正在想怎么讲' : '正在写')}
                  </span>
                  <span className="gen-pct">
                    {genProg.chars === 0 ? '···' : Math.round(genPct) + '%'}
                  </span>
                </div>
                <div className="gen-sub">
                  {genProg.chars === 0
                    ? '已用 ' + genElapsed.toFixed(0) + ' 秒'
                    : `已写 ${genProg.cards} 段 · ${genProg.chars} 字 · 用了 ${genElapsed.toFixed(0)} 秒`}
                </div>

                {genThink.trim().length > 0 && (
                  <div className="think-box">
                    <button
                      className="think-toggle"
                      onClick={() => setThinkOpen((v) => !v)}
                    >
                      <span className={'tri' + (thinkOpen ? ' down' : '')}>▸</span>
                      看它正在想什么
                      <span className="think-len">
                        {genThinkLen > 1600 ? '只显示最近一段' : ''}
                      </span>
                    </button>
                    {thinkOpen && <div className="think-body">{genThink}</div>}
                  </div>
                )}
              </div>
            ) : (
              <textarea
                className="modal-input"
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={'比如：\n讲一下一次函数的图像，k 和 b 分别决定什么\n\n或者直接贴题：\n已知一次函数图像过点 (1,3) 和 (0,1)，求解析式。'}
              />
            )}
            {!genning && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void handleImage(f)
                    e.target.value = ''
                  }}
                />
                {mode === 'live' && !useSearch && (
                  <div className="try-row">免密钥体验
                    <button onClick={() => setDraft('2x+1=5')}>2x+1=5</button>
                    <button onClick={() => setDraft('y=2x+1')}>y=2x+1</button>
                    <button onClick={() => setDraft('3/5')}>3/5</button>
                  </div>
                )}
                <div className="img-row">
                  <button
                    className="img-add"
                    onClick={() => fileRef.current?.click()}
                    disabled={imgBusy}
                  >
                    <svg viewBox="0 0 24 24" width="15" height="15">
                      <path
                        d="M4 8h3l2-2h6l2 2h3v11H4z"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinejoin="round"
                      />
                      <circle cx="12" cy="13" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.7" />
                    </svg>
                    {imgBusy ? '正在认字…' : '拍题 / 上传图片'}
                  </button>
                  <span className="img-tip">也可以直接把图拖进来，或者按 Ctrl+V 粘贴</span>

                  {imgPreview && (
                    <div className="img-thumb">
                      <img src={imgPreview} alt="题目" />
                      <button
                        className="img-x"
                        title="移除"
                        onClick={() => setImgPreview('')}
                      >
                        ×
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            {genErr && <div className="modal-err" role="alert">{genErr}</div>}
            {!genning && <label className="save-row">
              <input type="checkbox" checked={useSearch} onChange={e => setUseSearch(e.target.checked)}/>
              联网查资料（会发送题目前 50 字）
            </label>}
            <label className="save-row">
              <input
                type="checkbox"
                checked={genSave}
                disabled={genning}
                onChange={(e) => setGenSave(e.target.checked)}
              />
              <span>存进课件库（以后能在标题那里找回来）</span>
            </label>

            <div className="modal-actions">
              <button className="btn-ghost" disabled={imgBusy} onClick={() => genning ? cancelGeneration() : setShowNew(false)}>
                {genning ? '停止生成' : '取消'}
              </button>
              <button
                className="btn-primary"
                onClick={generate}
                disabled={genning || imgBusy || !draft.trim()}
              >
                {genning ? '生成中…' : '生成讲解'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image()
    img.onload = () => res(img)
    img.onerror = () => rej(new Error('图片加载失败'))
    img.src = src
  })
}

function fmtDate(ts: number) {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmt(s: number) {
  const m = Math.floor(s / 60)
  const r = Math.floor(s % 60)
  return `${m}:${String(r).padStart(2, '0')}`
}
