#!/usr/bin/env bash
# 在【新服务器】上跑：装依赖、还原数据、起服务。
# 前置：代码已经放好（git clone 到 APP_DIR），deploy/setup.sh 已经跑过一次（装 node/nginx/systemd）。
# 用法：sudo bash deploy/migrate/import.sh /tmp/telegram-inbox-data-xxx.tar.gz
#   APP_DIR=/opt/-/telegram-inbox SERVICE_NAME=telegram-inbox bash deploy/migrate/import.sh /tmp/xxx.tar.gz
set -euo pipefail

ARCHIVE="${1:-}"
APP_DIR="${APP_DIR:-/opt/-/telegram-inbox}"
SERVICE_NAME="${SERVICE_NAME:-telegram-inbox}"
APP_USER="${APP_USER:-inbox}"
PORT="${PORT:-3000}"
CHROME_BIN="${CHROME_BIN:-/usr/bin/google-chrome}"

log() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[警告] %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m[错误] %s\033[0m\n' "$*" >&2; exit 1; }

[[ ${EUID} -eq 0 ]] || die "请使用 root 运行：sudo bash deploy/migrate/import.sh <备份包>"
[[ -n "$ARCHIVE" && -f "$ARCHIVE" ]] || die "用法：import.sh <export.sh 生成的 tar.gz>"
[[ -f "$APP_DIR/server.js" ]] || die "$APP_DIR 里没有 server.js：先把代码 clone 过去，并跑一次 deploy/setup.sh"

STAMP="$(date +%Y%m%d-%H%M%S)"

log "停止服务 $SERVICE_NAME"
systemctl stop "$SERVICE_NAME" 2>/dev/null || true

if [[ -d "$APP_DIR/data" ]]; then
  log "现有数据备份到 $APP_DIR/data.bak-$STAMP"
  cp -a "$APP_DIR/data" "$APP_DIR/data.bak-$STAMP"
fi

log "还原数据"
tar xzf "$ARCHIVE" -C "$APP_DIR"
chown -R "$APP_USER:$APP_USER" "$APP_DIR/data" "$APP_DIR/.env"
chmod 600 "$APP_DIR/.env"
find "$APP_DIR/data/accounts" -maxdepth 1 -mindepth 1 -type d -exec chmod 700 {} + 2>/dev/null || true

log "调整 .env"
set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" "$APP_DIR/.env"; then
    sed -i "s|^${key}=.*|${key}=${value}|" "$APP_DIR/.env"
  else
    printf '%s=%s\n' "$key" "$value" >> "$APP_DIR/.env"
  fi
}
# 新机器上浏览器直接跑在本机，原来的远端 CDP 隧道配置要清掉，否则会一直连 127.0.0.1:9222 失败
if grep -q '^FACEBOOK_CDP_URL=.\+' "$APP_DIR/.env"; then
  warn "发现 FACEBOOK_CDP_URL，已清空（新机器改为本机跑 Chrome）"
fi
set_env FACEBOOK_CDP_URL ""
set_env FACEBOOK_BROWSER_EXECUTABLE "$CHROME_BIN"
set_env FACEBOOK_MIN_AVAILABLE_MB "800"
grep -q '^FACEBOOK_ENABLED=' "$APP_DIR/.env" || set_env FACEBOOK_ENABLED true
if grep -q '^PUBLIC_ORIGIN=' "$APP_DIR/.env"; then
  warn "PUBLIC_ORIGIN=$(grep '^PUBLIC_ORIGIN=' "$APP_DIR/.env" | cut -d= -f2-) —— 域名如果换了记得一起改"
fi

if [[ ! -x "$CHROME_BIN" ]]; then
  log "安装 Google Chrome"
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /etc/apt/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" \
    > /etc/apt/sources.list.d/google-chrome.list
  apt-get update -qq
  apt-get install -y google-chrome-stable
fi

log "安装 Node 依赖"
cd "$APP_DIR"
# setup.sh 已经把 node_modules 装成 root 所有并设了 a+rX；这里只在缺失时重装，避免普通用户删不动
if [[ ! -d node_modules ]]; then
  npm ci --omit=dev
fi
npm install --no-save playwright
chmod -R a+rX node_modules

log "安装 Playwright 浏览器"
install -d -o "$APP_USER" -g "$APP_USER" -m 755 "/var/lib/$SERVICE_NAME/.cache"
sudo -u "$APP_USER" env HOME="/var/lib/$SERVICE_NAME" PLAYWRIGHT_BROWSERS_PATH="/var/lib/$SERVICE_NAME/.cache/ms-playwright" \
  npx playwright install chromium

log "写入 Playwright 环境变量"
DROPIN="/etc/systemd/system/${SERVICE_NAME}.service.d"
install -d -m 0755 "$DROPIN"
cat > "$DROPIN/playwright.conf" <<EOF
[Service]
Environment=HOME=/var/lib/$SERVICE_NAME
Environment=PLAYWRIGHT_BROWSERS_PATH=/var/lib/$SERVICE_NAME/.cache/ms-playwright
EOF

log "启动服务"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"

log "等待健康检查"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/tmp/ti-health.json 2>/dev/null; then
    printf '健康检查通过：%s\n' "$(cat /tmp/ti-health.json)"
    printf '\n后续：\n'
    printf '  1. 确认域名已解析到新机器 IP，再跑 certbot 签证书\n'
    printf '  2. 登录后台点一次「重连」，让浏览器账号在新机器上重新建立会话\n'
    printf '  3. 观察 10 分钟日志：journalctl -u %s -f | grep -iE "facebook|error"\n' "$SERVICE_NAME"
    exit 0
  fi
  sleep 2
done

warn "服务 30 秒内没起来，看日志：journalctl -u ${SERVICE_NAME} -n 80 --no-pager"
exit 1
