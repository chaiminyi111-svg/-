#!/usr/bin/env bash
# 打 Windows 客户端包并发布到 public/downloads/。
# 版本号只认 desktop/package.json，不要在这里写死。
set -euo pipefail
cd "$(dirname "$0")"

VERSION="$(node -p "require('./package.json').version")"
echo "打包 ailis ${VERSION}"

npm install --no-audit --no-fund
npm run pack:win

python3 - "$VERSION" <<'PY'
import hashlib, json, math, re, sys, zipfile
from datetime import datetime, timezone
from pathlib import Path

version = sys.argv[1]
root = Path.cwd().parent
src = root / "desktop" / "dist" / "ailis-win32-x64"
downloads = root / "public" / "downloads"
downloads.mkdir(parents=True, exist_ok=True)
out = downloads / f"ailis-agent-win-x64-{version}.zip"

with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in sorted(src.rglob("*")):
        if path.is_file():
            archive.write(path, Path("ailis") / path.relative_to(src))
    archive.write(root / "desktop" / "README.txt", Path("ailis") / "使用说明.txt")

sha256 = hashlib.sha256(out.read_bytes()).hexdigest()
meta = {
    "version": version,
    "platform": "windows-x64",
    "file": out.name,
    "size": out.stat().st_size,
    "sha256": sha256,
    "url": "/downloads/" + out.name,
    "releasedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
}
(downloads / "latest.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")

# 分卷：给国际线路不稳的人用，3 个约 50 MB 的分卷 + 合并解压脚本
parts_dir = downloads / "parts"
parts_dir.mkdir(parents=True, exist_ok=True)
for stale in parts_dir.glob("*"):
    if stale.is_file():
        stale.unlink()
count, size = 3, math.ceil(meta["size"] / 3)
names = []
with out.open("rb") as fh:
    for index in range(1, count + 1):
        name = f"{out.name}.part{index}"
        (parts_dir / name).write_bytes(fh.read(size))
        names.append(name)

bat = f"""@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set NAME={out.name}
set WANT={sha256}
echo 正在合并分卷...
copy /b {'+'.join(names)} %NAME% >nul
if errorlevel 1 goto fail
echo 正在校验并解压...
powershell -NoProfile -Command "$h=(Get-FileHash -Algorithm SHA256 '%NAME%').Hash.ToLower(); if ($h -ne '%WANT%') {{ Write-Host ('校验失败，实际 SHA256：' + $h); exit 1 }}; Expand-Archive -LiteralPath '%NAME%' -DestinationPath '.' -Force; Write-Host '校验通过，已解压完成'; Start-Process (Join-Path (Get-Location) 'ailis')"
if errorlevel 1 goto fail
del /q %NAME%
echo 完成，双击 ailis.exe 即可使用。
pause
exit /b 0
:fail
echo.
echo 合并或校验失败：请确认 3 个分卷和本文件在同一个文件夹，然后重新运行本文件。
pause
exit /b 1
"""
(parts_dir / "merge-and-unzip.bat").write_text(bat, encoding="utf-8")

# 一键脚本：curl 断点续传 + SHA256 校验 + 解压，给国际线路不稳的人用
import subprocess
subprocess.run([sys.executable, str(root / "desktop" / "write-install-bat.py"), str(downloads)], check=True)

# 下载页的静态兜底（拿不到 latest.json 时用）跟着版本走，避免写死后过期
page = root / "public" / "download.html"
text = page.read_text()
text = re.sub(r"/downloads/ailis-agent-win-x64-\d+\.\d+\.\d+\.zip",
              f"/downloads/ailis-agent-win-x64-{version}.zip", text)
text = re.sub(r'(<b id="versionText">)\d+\.\d+\.\d+(</b>)', rf"\g<1>{version}\g<2>", text)
page.write_text(text)

print(json.dumps(meta, ensure_ascii=False, indent=2))
print("分卷：", [(n, (parts_dir / n).stat().st_size) for n in names])
PY
