"""Run with a clean Python 3.12 x64 environment after npm run build."""
import argparse
import importlib.util
import ssl
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent
RELEASE = ROOT / "release"


def build(edition):
    if not (ROOT / "dist/index.html").is_file():
        raise SystemExit("Run npm run build first")
    stage = RELEASE / edition
    folder = stage / "jiangtu"
    if any((folder / f).exists() for f in (".env", "data", "models")):
        raise SystemExit(f"Move your portable data out of {folder} before rebuilding.")
    options = [
        "--onedir", "--noconfirm", "--noupx", "--name", "jiangtu",
        "--workpath", str(ROOT / "build" / edition), "--distpath", str(stage),
        "--specpath", str(ROOT / "build" / edition),
        "--add-data", str(ROOT / "dist") + ":dist",
        "--copy-metadata", "edge-tts",
        "--hidden-import", "uvicorn.protocols.websockets.websockets_sansio_impl",
    ]
    # Some Python distributions ship a CA distrust list next to ssl.py.
    # Preserve the runtime's trust policy in the frozen application.
    for bundle in Path(ssl.__file__).parent.glob("*-rejected-cas.pem"):
        options.extend(["--add-data", f"{bundle}:."])
    for name in ("scipy", "matplotlib", "PIL", "pandas", "tkinter", "IPython", "pytest"):
        options.extend(["--exclude-module", name])
    if edition == "lite":
        options.extend(["--exclude-module", "sherpa_onnx", "--exclude-module", "numpy"])
    else:
        for name in ("sherpa_onnx", "numpy"):
            if importlib.util.find_spec(name) is None:
                raise SystemExit("Full edition requires server/requirements.txt")
        options.extend(["--collect-binaries", "sherpa_onnx", "--copy-metadata", "sherpa-onnx"])
    subprocess.run([sys.executable, "-m", "PyInstaller", *options, "run.py"], cwd=ROOT, check=True)
    archive = RELEASE / f"jiangtu-win64-{edition}-v0.2.0.zip"
    with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as out:
        out.write(ROOT / "使用说明.md", "jiangtu/使用说明.md")
        out.write(folder / "jiangtu.exe", "jiangtu/jiangtu.exe")
        for file in sorted((folder / "_internal").rglob("*")):
            if file.is_file():
                out.write(file, file.relative_to(stage))
    print(archive.name, archive.stat().st_size, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("edition", choices=("lite", "full", "both"), default="both", nargs="?")
    args = parser.parse_args()
    for name in (("lite", "full") if args.edition == "both" else (args.edition,)):
        build(name)
