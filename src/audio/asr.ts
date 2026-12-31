/**
 * 麦克风采集 -> 16kHz 单声道 Int16 PCM -> WebSocket 流式送后端
 * 后端用 sherpa-onnx 流式识别，逐字回传 partial 结果。
 */

const TARGET_RATE = 16000

/** 线性插值重采样到 16k（够用且零依赖） */
function resample(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_RATE) return input
  const ratio = fromRate / TARGET_RATE
  const outLen = Math.floor(input.length / ratio)
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, input.length - 1)
    const frac = pos - i0
    out[i] = input[i0] * (1 - frac) + input[i1] * frac
  }
  return out
}

function toInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length)
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

export interface AsrHandlers {
  onPartial?: (text: string) => void
  onFinal?: (text: string) => void
  onError?: (msg: string) => void
  onStatus?: (s: 'connecting' | 'listening' | 'stopped') => void
}

export class MicAsr {
  private ws: WebSocket | null = null
  private ctx: AudioContext | null = null
  private stream: MediaStream | null = null
  private node: AudioWorkletNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private handlers: AsrHandlers = {}
  private finalText = ''

  private finish?: () => void
  private closed = false

  async start(h: AsrHandlers) {
    this.handlers = h
    h.onStatus?.('connecting')
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws/asr`)
    this.ws = ws
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('语音模型加载超时')), 65000)
        let ready = false
        const fail = (msg: string) => {
          clearTimeout(timer)
          if (!ready) reject(new Error(msg))
          else if (!this.closed && !this.finish) h.onError?.(msg)
          this.close()
        }
        ws.onerror = () => fail('语音服务连接失败')
        ws.onclose = () => fail('语音服务连接已断开')
        ws.onmessage = (ev) => {
          let msg
          try { msg = JSON.parse(ev.data) } catch { return }
          if (msg.type === 'status' && msg.text === 'ready') {
            ready = true
            clearTimeout(timer)
            resolve()
          } else if (msg.type === 'partial') h.onPartial?.(msg.text)
          else if (msg.type === 'final') {
            this.finalText = msg.text ?? ''
            h.onFinal?.(this.finalText)
            this.finish?.()
          } else if (msg.type === 'error') fail(msg.error)
        }
      })
      if (this.closed) return
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (this.closed) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      this.stream = stream
      const ctx = new AudioContext()
      this.ctx = ctx
      await ctx.audioWorklet.addModule('/pcm-worklet.js')
      if (this.closed) return
      this.source = ctx.createMediaStreamSource(stream)
      this.node = new AudioWorkletNode(ctx, 'pcm-capture')
      this.node.port.onmessage = (ev) => {
        if (ws.readyState === WebSocket.OPEN && !this.closed && !this.finish) {
          ws.send(toInt16(resample(ev.data, ctx.sampleRate)).buffer)
        }
      }
      this.source.connect(this.node)
      h.onStatus?.('listening')
    } catch (e) {
      this.close()
      throw e
    }
  }

  async stop(): Promise<string> {
    this.handlers.onStatus?.('stopped')
    this.releaseMic()
    const ws = this.ws
    try {
      if (ws?.readyState === WebSocket.OPEN) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4000)
          this.finish = () => { clearTimeout(timer); resolve() }
          ws.send(JSON.stringify({ type: 'end' }))
        })
      }
      return this.finalText
    } finally {
      this.close()
    }
  }

  private releaseMic() {
    this.node?.disconnect()
    this.source?.disconnect()
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = null
    void this.ctx?.close().catch(() => {})
    this.ctx = null
  }

  close() {
    this.closed = true
    this.finish?.()
    this.releaseMic()
    this.ws?.close()
    this.ws = null
  }
}
