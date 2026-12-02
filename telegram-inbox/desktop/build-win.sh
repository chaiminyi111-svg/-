#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

npm install --no-audit --no-fund
npm run pack:win

python3 - <<'PY'
from pathlib import Path
import hashlib, json, zipfile

root = Path.cwd().parent
src = root / "desktop" / "dist" / "AILIS客服端-win32-x64"
out = root / "public" / "downloads" / "ailis-agent-win-x64-1.4.0.zip"
out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
    for path in sorted(src.rglob("*")):
        if path.is_file():
            archive.write(path, Path("AILIS客服端") / path.relative_to(src))
    archive.write(root / "desktop" / "README.txt", Path("AILIS客服端") / "使用说明.txt")
meta = {
    "version": "1.4.0",
    "platform": "windows-x64",
    "file": out.name,
    "size": out.stat().st_size,
    "sha256": hashlib.sha256(out.read_bytes()).hexdigest(),
    "url": "/downloads/" + out.name
}
(root / "public" / "downloads" / "latest.json").write_text(
    json.dumps(meta, ensure_ascii=False, indent=2) + "\n"
)
print(json.dumps(meta, ensure_ascii=False, indent=2))
PY
