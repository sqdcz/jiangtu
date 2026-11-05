"""配置：模型路径、LLM 密钥。全部可用环境变量或 .env 覆盖。"""

import os
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).parent / ".env")
except Exception:
    pass

# ---- 流式 ASR 模型（sherpa-onnx transducer 格式）----
DEFAULT_ASR_DIR = r"D:\admin\文档\.workbuddy\2026-10-30-18-44-53\MosMos-xasr-model\480ms"
_home = os.environ.get("JIANGTU_HOME")
_local = Path(_home) / "models" / "480ms" if _home else None

if os.environ.get("JIANGTU_ASR_DIR"):
    ASR_DIR = Path(os.environ["JIANGTU_ASR_DIR"])
elif _local and _local.exists():
    ASR_DIR = _local
else:
    ASR_DIR = Path(DEFAULT_ASR_DIR)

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
    return bool(LLM_API_KEY)


def asr_ready() -> bool:
    return all(p.exists() for p in (ASR_TOKENS, ASR_ENCODER, ASR_DECODER, ASR_JOINER))
