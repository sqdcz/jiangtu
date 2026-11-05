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

  async start(h: AsrHandlers) {
    this.handlers = h
    this.finalText = ''
    h.onStatus?.('connecting')

    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    this.ws = new WebSocket(`${proto}://${location.host}/ws/asr`)
    this.ws.binaryType = 'arraybuffer'

    await new Promise<void>((resolve, reject) => {
      const ws = this.ws!
      ws.onopen = () => resolve()
      ws.onerror = () => reject(new Error('ASR 服务连接失败'))
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data)
          if (msg.type === 'partial') h.onPartial?.(msg.text)
          else if (msg.type === 'final') {
            this.finalText = msg.text
            h.onFinal?.(msg.text)
          } else if (msg.type === 'error') h.onError?.(msg.error)
        } catch {
          /* ignore */
        }
      }
    })

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (e: any) {
      h.onError?.('麦克风打不开：' + (e?.message ?? e))
      this.close()
      throw e
    }

    this.ctx = new AudioContext()
    await this.ctx.audioWorklet.addModule('/pcm-worklet.js')
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture')

    this.node.port.onmessage = (ev) => {
      const chunk = ev.data as Float32Array
      const rs = resample(chunk, this.ctx!.sampleRate)
      const pcm = toInt16(rs)
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(pcm.buffer)
    }

    this.source.connect(this.node)
    // 不连 destination，避免自己听到自己
    h.onStatus?.('listening')
  }

  /** 停止录音并等待最终结果 */
  async stop(): Promise<string> {
    this.handlers.onStatus?.('stopped')
    try {
      this.node?.disconnect()
      this.source?.disconnect()
      this.stream?.getTracks().forEach((t) => t.stop())
    } catch {
      /* ignore */
    }

    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'end' }))
      // 等后端返回 final
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => resolve(), 4000)
        const oldOnMsg = this.ws!.onmessage
        this.ws!.onmessage = (ev) => {
          oldOnMsg?.call(this.ws!, ev)
          try {
            const m = JSON.parse(ev.data)
            if (m.type === 'final') {
              clearTimeout(timer)
              resolve()
            }
          } catch {
            /* ignore */
          }
        }
      })
    }

    this.close()
    return this.finalText
  }

  private close() {
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
    try {
      this.ctx?.close()
    } catch {
      /* ignore */
    }
    this.ctx = null
    this.stream = null
  }
}
