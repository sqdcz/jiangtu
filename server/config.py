"""配置：模型路径、LLM 密钥。全部可用环境变量或 .env 覆盖。"""

import os
from importlib.util import find_spec
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

HOME = Path(os.environ.get("JIANGTU_HOME") or Path(__file__).parent)
ENV_PATH = HOME / ".env"
load_dotenv(ENV_PATH, interpolate=False)

ASR_AVAILABLE = find_spec("sherpa_onnx") is not None and find_spec("numpy") is not None
ASR_DIR = Path(os.environ.get("JIANGTU_ASR_DIR") or HOME / "models" / "480ms")

ASR_TOKENS = ASR_DIR / "tokens.txt"
ASR_ENCODER = ASR_DIR / "encoder-480ms.onnx"
ASR_DECODER = ASR_DIR / "decoder-480ms.onnx"
ASR_JOINER = ASR_DIR / "joiner-480ms.onnx"

SAMPLE_RATE = 16000
ASR_NUM_THREADS = int(os.environ.get("JIANGTU_ASR_THREADS", "4"))

# ---- LLM（OpenAI 兼容协议，DeepSeek / 豆包 / 通义 / 本地 vLLM 都行）----
LLM_BASE_URL = os.environ.get("JIANGTU_BASE_URL", "https://api.deepseek.com/v1")
LLM_API_KEY = os.environ.get("JIANGTU_API_KEY", "")
LLM_MODEL = os.environ.get("JIANGTU_MODEL", "deepseek-chat")


def llm_ready() -> bool:
    return bool(LLM_MODEL and (LLM_API_KEY or urlsplit(LLM_BASE_URL).hostname in ("localhost", "127.0.0.1", "::1")))


def headers() -> dict[str, str]:
    result = {"Content-Type": "application/json"}
    if LLM_API_KEY:
        result["Authorization"] = f"Bearer {LLM_API_KEY}"
    return result


def asr_ready() -> bool:
    return ASR_AVAILABLE and all(p.is_file() for p in (ASR_TOKENS, ASR_ENCODER, ASR_DECODER, ASR_JOINER))
