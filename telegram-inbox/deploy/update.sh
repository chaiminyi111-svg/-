#!/usr/bin/env bash
# 更新已在服务器上运行的实例：备份数据库 → 替换代码 → 装依赖 → 重启 → 健康检查
# 用法：
#   sudo SOURCE_DIR=/tmp/telegram-inbox bash deploy/update.sh
#   不带 SOURCE_DIR 时只做备份 + 重启（代码需先自行放到 APP_DIR）
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/-/telegram-inbox}"
SERVICE_NAME="${SERVICE_NAME:-telegram-inbox}"
SOURCE_DIR="${SOURCE_DIR:-}"
PORT="${PORT:-3000}"
BACKUP_KEEP="${BACKUP_KEEP:-10}"

log() { printf '\033[32m[update]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[update]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[update]\033[0m %s\n' "$*" >&2; exit 1; }

[[ -f "$APP_DIR/server.js" ]] || die "未找到 $APP_DIR/server.js，请设置 APP_DIR"
if [[ -n "$SOURCE_DIR" ]]; then
  [[ -f "$SOURCE_DIR/server.js" ]] || die "未找到 $SOURCE_DIR/server.js"
fi

SUDO=""
if [[ "$(id -u)" -ne 0 ]]; then
  command -v sudo >/dev/null || die "需要 root 或 sudo"
  SUDO="sudo"
fi

APP_USER="${APP_USER:-$(stat -c '%U' "$APP_DIR/data" 2>/dev/null || echo root)}"

if [[ -f "$APP_DIR/.env" ]]; then
  ENV_PORT="$(grep -E '^PORT=' "$APP_DIR/.env" | tail -1 | cut -d= -f2- | tr -d '"'"'"' ')"
  [[ -n "${ENV_PORT:-}" ]] && PORT="$ENV_PORT"
fi

BACKUP_DIR="$APP_DIR/data/backups"
$SUDO install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$BACKUP_DIR" 2>/dev/null || $SUDO install -d -m 700 "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"

if [[ -f "$APP_DIR/data/inbox.db" ]]; then
  if command -v sqlite3 >/dev/null; then
    $SUDO sqlite3 "$APP_DIR/data/inbox.db" ".backup '$BACKUP_DIR/inbox-$STAMP.db'" && log "数据库已备份：$BACKUP_DIR/inbox-$STAMP.db"
  else
    $SUDO tar czf "$BACKUP_DIR/inbox-$STAMP.tar.gz" -C "$APP_DIR/data" inbox.db inbox.db-wal inbox.db-shm 2>/dev/null \
      && log "数据库已打包备份：$BACKUP_DIR/inbox-$STAMP.tar.gz" \
      || warn "数据库备份失败，继续执行（请谨慎）"
  fi
  # 只保留最近 N 份
  ls -1t "$BACKUP_DIR"/inbox-* 2>/dev/null | tail -n +$((BACKUP_KEEP + 1)) | while read -r old; do
    $SUDO rm -f "$old"
  done
fi

if [[ -n "$SOURCE_DIR" ]]; then
  log "同步代码：$SOURCE_DIR → $APP_DIR"
  if command -v rsync >/dev/null; then
    $SUDO rsync -a --delete \
      --exclude 'data/' --exclude '.env' --exclude 'node_modules/' --exclude 'logs/' --exclude '.git/' \
      "$SOURCE_DIR"/ "$APP_DIR"/
  else
    (cd "$SOURCE_DIR" && tar cf - --exclude=data --exclude=.env --exclude=node_modules --exclude=logs --exclude=.git .) \
      | (cd "$APP_DIR" && $SUDO tar xf -)
  fi
fi

log "安装依赖（生产依赖）"
(cd "$APP_DIR" && $SUDO npm install --omit=dev --no-audit --no-fund)

log "重启服务 $SERVICE_NAME"
$SUDO systemctl restart "$SERVICE_NAME"
sleep 3

if ! $SUDO systemctl is-active --quiet "$SERVICE_NAME"; then
  $SUDO journalctl -u "$SERVICE_NAME" -n 40 --no-pager || true
  die "服务启动失败，已输出最近日志"
fi

log "健康检查"
for _ in $(seq 1 15); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/api/health" || true)"
  if [[ "$code" == "200" ]]; then
    log "更新完成，/api/health 返回 200"
    $SUDO journalctl -u "$SERVICE_NAME" -n 15 --no-pager || true
    exit 0
  fi
  sleep 1
done

$SUDO journalctl -u "$SERVICE_NAME" -n 40 --no-pager || true
die "健康检查未通过（最后状态码 ${code:-无响应}）"
