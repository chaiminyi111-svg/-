#!/usr/bin/env bash
# 在【旧服务器】上跑：把代码之外的运行数据打包成一个 tar.gz，拷到新机器再跑 import.sh。
# 用法：sudo bash deploy/migrate/export.sh [输出文件]
#   APP_DIR=/opt/-/telegram-inbox sudo bash deploy/migrate/export.sh /tmp/ti-data.tar.gz
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/-/telegram-inbox}"
OUT="${1:-/tmp/telegram-inbox-data-$(date +%Y%m%d-%H%M).tar.gz}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m[错误] %s\033[0m\n' "$*" >&2; exit 1; }

[[ -f "$APP_DIR/data/inbox.db" ]] || die "没找到 $APP_DIR/data/inbox.db，请用 APP_DIR=... 指定项目目录"
[[ -f "$APP_DIR/.env" ]] || die "没找到 $APP_DIR/.env"

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

log "导出数据库快照（服务运行中也能拿到一致副本）"
mkdir -p "$STAGE/data"
# 直接 cp 正在写入的 SQLite 可能拷到半截页；VACUUM INTO 出来的是事务一致的完整副本
node -e '
const { DatabaseSync } = require("node:sqlite");
const [src, dst] = process.argv.slice(1);
const q = (v) => "'"'"'" + v.replace(/'"'"'/g, "'"'"''"'"'") + "'"'"'";
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO ${q(dst)}`);
db.close();
' "$APP_DIR/data/inbox.db" "$STAGE/data/inbox.db"

log "导出账号目录、上传文件、配置"
# 整个 data 目录都带上（账号 session、WhatsApp 扫码目录等），只排除数据库本体
tar -C "$APP_DIR/data" -cf - --exclude='./inbox.db' --exclude='./inbox.db-wal' --exclude='./inbox.db-shm' . \
  | tar -C "$STAGE/data" -xf -
cp -a "$APP_DIR/.env" "$STAGE/.env"

if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" rev-parse HEAD > "$STAGE/COMMIT" 2>/dev/null || true
fi

log "打包到 $OUT"
tar czf "$OUT" -C "$STAGE" .
chmod 600 "$OUT"

log "完成"
printf '包大小：%s\n' "$(du -h "$OUT" | cut -f1)"
printf '数据库大小：%s\n' "$(du -h "$STAGE/data/inbox.db" | cut -f1)"
printf '\n下一步：\n'
printf '  scp %s root@新服务器:/tmp/\n' "$OUT"
printf '  新服务器上：sudo bash deploy/migrate/import.sh /tmp/%s\n' "$(basename "$OUT")"
