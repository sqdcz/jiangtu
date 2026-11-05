"""打包入口。

PyInstaller 不能直接打包带相对导入的 main.py，用这个文件当入口。
打包后双击 exe 就会起服务并自动打开浏览器。
"""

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
    for port in range(start, start + 30):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return start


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

    port = find_port()
    print("=" * 52)
    print("  讲透 · AI 一对一老师")
    print("=" * 52)
    print(f"  服务地址： http://127.0.0.1:{port}")
    print(f"  数据目录： {APP_DIR}")
    print("  关掉这个窗口就停止服务")
    print("=" * 52)

    threading.Thread(target=open_browser, args=(port,), daemon=True).start()

    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
