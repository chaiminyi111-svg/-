#!/usr/bin/env bash
# 打 Windows 客户端包并发布到 public/downloads/。
# 版本号只认 desktop/package.json，不要在这里写死。
set -euo pipefail
cd "$(dirname "$0")"

VERSION="$(node -p "require('./package.json').version")"
echo "打包 AILIS客服端 ${VERSION}"

npm install --no-audit --no-fund
npm run pack:win

python3 - "$VERSION" <<'PY'
import hashlib, json, re, sys, zipfile
from datetime import datetime, timezone
from pathlib import Path

version = sys.argv[1]
root = Path.cwd().parent
src = root / "desktop" / "dist" / "AILIS客服端-win32-x64"
downloads = root / "public" / "downloads"
downloads.mkdir(parents=True, exist_ok=True)
out = downloads / f"ailis-agent-win-x64-{version}.zip"

with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in sorted(src.rglob("*")):
        if path.is_file():
            archive.write(path, Path("AILIS客服端") / path.relative_to(src))
    archive.write(root / "desktop" / "README.txt", Path("AILIS客服端") / "使用说明.txt")

meta = {
    "version": version,
    "platform": "windows-x64",
    "file": out.name,
    "size": out.stat().st_size,
    "sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
    "url": "/downloads/" + out.name,
    "releasedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
}
(downloads / "latest.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")

# 下载页的静态兜底（拿不到 latest.json 时用）跟着版本走，避免写死后过期
page = root / "public" / "download.html"
text = page.read_text()
text = re.sub(r"/downloads/ailis-agent-win-x64-\d+\.\d+\.\d+\.zip",
              f"/downloads/ailis-agent-win-x64-{version}.zip", text)
text = re.sub(r'(<b id="versionText">)\d+\.\d+\.\d+(</b>)', rf"\g<1>{version}\g<2>", text)
page.write_text(text)

print(json.dumps(meta, ensure_ascii=False, indent=2))
PY
