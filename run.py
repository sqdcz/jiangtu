"""打包入口。

PyInstaller 不能直接打包带相对导入的 main.py，用这个文件当入口。
打包后双击 exe 就会起服务并自动打开浏览器。
"""

import argparse
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

# 打包后 __file__ 在临时目录，数据目录要跟着 exe 走
if getattr(sys, "frozen", False):
    APP_DIR = Path(sys.executable).parent
else:
    APP_DIR = Path(__file__).parent

os.environ.setdefault("JIANGTU_HOME", str(APP_DIR))


def find_port(start: int = 8000) -> int:
    for port in range(start, min(start + 30, 65536)):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    raise RuntimeError("未找到可用端口，请关闭其他实例后重试")


def open_browser(port: int):
    url = f"http://127.0.0.1:{port}"
    for _ in range(60):
        time.sleep(0.5)
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                webbrowser.open(url)
                return
    webbrowser.open(url)


def main():
    from server.main import app

    parser = argparse.ArgumentParser(description="讲透本地服务")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--self-test", action="store_true", help="检查运行时和资源后退出")
    args = parser.parse_args()
    if args.self_test:
        import httpx
        import edge_tts
        from server import config, tools
        from server.main import DIST
        if not (DIST / "index.html").is_file() or not tools.verify_identity("2x", "x+x")["ok"]:
            raise RuntimeError("缺少网页资源或验算组件")
        with httpx.Client():
            pass
        if config.ASR_AVAILABLE:
            import sherpa_onnx
            import numpy
        print("OK", "full" if config.ASR_AVAILABLE else "lite")
        return
    port = find_port(args.port)
    print("=" * 52)
    print("  讲透 · AI 一对一老师")
    print("=" * 52)
    print(f"  服务地址： http://127.0.0.1:{port}")
    print(f"  数据目录： {os.environ['JIANGTU_HOME']}")
    print("  关掉这个窗口就停止服务")
    print("=" * 52)

    if not args.no_browser:
        threading.Thread(target=open_browser, args=(port,), daemon=True).start()

    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
