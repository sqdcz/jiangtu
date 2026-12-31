"""流式语音识别封装（sherpa-onnx transducer）。

模型是 480ms 分块的流式 Zipformer：每喂 480ms 音频就能吐一次结果，
因此边说边出字，延迟很低。
"""

from __future__ import annotations

import threading
from typing import Optional


from . import config

_recognizer = None
_lock = threading.Lock()


def get_recognizer():
    """懒加载并复用单例。首次加载 600MB 模型需要几秒，之后每路连接共享。"""
    global _recognizer
    if _recognizer is not None:
        return _recognizer

    with _lock:
        if _recognizer is not None:
            return _recognizer

        import sherpa_onnx

        if not config.asr_ready():
            raise RuntimeError(f"ASR 模型文件不全，检查目录：{config.ASR_DIR}")

        _recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(config.ASR_TOKENS),
            encoder=str(config.ASR_ENCODER),
            decoder=str(config.ASR_DECODER),
            joiner=str(config.ASR_JOINER),
            num_threads=config.ASR_NUM_THREADS,
            sample_rate=config.SAMPLE_RATE,
            feature_dim=80,
            decoding_method="greedy_search",
            provider="cpu",
            enable_endpoint_detection=True,
            rule1_min_trailing_silence=2.4,
            rule2_min_trailing_silence=1.2,
            rule3_min_utterance_length=20.0,
        )
        return _recognizer


class AsrSession:
    """一路 WebSocket 对应一个 session。"""

    def __init__(self) -> None:
        self.rec = get_recognizer()
        self.stream = self.rec.create_stream()
        self.last_text = ""

    def feed(self, pcm_int16: bytes) -> Optional[str]:
        """喂一段 16k 单声道 int16 PCM，返回有变化时的当前识别文本。"""
        if not pcm_int16:
            return None
        import numpy as np

        samples = np.frombuffer(pcm_int16, dtype=np.int16).astype(np.float32) / 32768.0
        self.stream.accept_waveform(config.SAMPLE_RATE, samples)
        self._drain()
        return self._take()

    def _drain(self) -> None:
        while self.rec.is_ready(self.stream):
            self.rec.decode_stream(self.stream)

    def _take(self) -> Optional[str]:
        text = self.rec.get_result(self.stream)
        if text != self.last_text:
            self.last_text = text
            return text
        return None

    def finish(self) -> str:
        """补一段静音把尾巴上的字逼出来，然后收尾。"""
        import numpy as np

        pad = np.zeros(int(config.SAMPLE_RATE * 0.5), dtype=np.float32)
        self.stream.accept_waveform(config.SAMPLE_RATE, pad)
        self.stream.input_finished()
        self._drain()
        text = self.rec.get_result(self.stream)
        self.last_text = text
        return text
