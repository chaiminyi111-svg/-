// 数据大屏。依赖 app.js 的全局：$ / api / escapeHtml / openStatsModal，必须排在 app.js 之后加载。
const SCREEN_REFRESH_MS = 10000;

const screenState = {
  data: null,
  timer: null,
  clockTimer: null,
  loading: false
};

function screenNumber(value) {
  return Number(value || 0).toLocaleString("zh-CN");
}

function screenPair(first, second) {
  return `${screenNumber(first)}/${screenNumber(second)}`;
}

function screenDate(value) {
  if (!value) return "长期有效";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "长期有效";
  const pad = part => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function screenClockText() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false
  }).formatToParts(new Date());
  const pick = type => parts.find(part => part.type === type)?.value || "";
  const year = pick("year");
  const month = pick("month").replace(/^0/, "");
  const day = pick("day").replace(/^0/, "");
  return `${year}/${month}/${day}(${pick("weekday")}) 【${pick("hour")}:${pick("minute")}:${pick("second")}】`;
}

function startScreenClock() {
  const node = $("#screenClock");
  if (!node) return;
  const tick = () => { node.textContent = screenClockText(); };
  tick();
  if (!screenState.clockTimer) screenState.clockTimer = setInterval(tick, 1000);
}

const SCREEN_FEATURE_ICONS = {
  ai: "AI", translate: "译", media: "图", groups: "组", ops: "巡"
};

const SCREEN_CHANNEL_SHORT = {
  telegram_bot: "TG", telegram_user: "TG", telegram: "TG",
  whatsapp_web: "WA", whatsapp: "WA", facebook: "FB"
};

const SCREEN_AVATAR_CLASS = {
  whatsapp_web: "wa", whatsapp: "wa", facebook: "fb"
};

function renderScreenFeatures(features) {
  const list = $("#screenFeatures");
  if (!list) return;
  list.replaceChildren();
  for (const feature of features || []) {
    const item = document.createElement("li");
    item.className = "feature-item" + (feature.enabled ? "" : " off");
    const icon = document.createElement("span");
    icon.className = "feature-icon";
    icon.textContent = SCREEN_FEATURE_ICONS[feature.key] || "·";
    const name = document.createElement("span");
    name.className = "feature-name";
    name.textContent = feature.label;
    const state = document.createElement("span");
    state.className = "feature-state";
    state.textContent = feature.enabled ? "开启" : "关闭";
    item.append(icon, name, state);
    list.appendChild(item);
  }
}

// 组里手动重置过就显示实际重置时间，没重置过才显示每天 12:00 的自动清零点
function screenResetLabel(data) {
  const at = data?.reset?.resetAt ? new Date(data.reset.resetAt) : null;
  if (at && !Number.isNaN(at.getTime())) {
    const time = at.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
    return `${time} 已重置`;
  }
  return `${String(data?.dayStartHour ?? 0).padStart(2, "0")}:00:00`;
}

function renderScreenKpis(data) {
  const box = $("#screenKpis");
  if (!box) return;
  const cards = [
    ["到期日期", data.plan?.expiresAt ? screenDate(data.plan.expiresAt).slice(0, 10) : "长期有效", false],
    ["套餐席位", data.seats?.assigned ? screenNumber(data.seats.assigned) : "—", true],
    ["在用客服", screenNumber(data.seats?.used), true],
    ["统计重置", screenResetLabel(data), false]
  ];
  box.replaceChildren();
  for (const [label, value, accent] of cards) {
    const card = document.createElement("div");
    card.className = "kpi" + (accent ? " accent" : "");
    const name = document.createElement("span");
    name.className = "kpi-label";
    name.textContent = label;
    const number = document.createElement("strong");
    number.className = "kpi-value";
    number.textContent = value;
    card.append(name, number);
    box.appendChild(card);
  }
}

function renderScreenTiles(data) {
  const box = $("#screenTiles");
  if (!box) return;
  const tiles = [
    ["在线APP", screenNumber(data.accounts?.online), false],
    ["总APP数量", screenNumber(data.accounts?.total), false],
    ["重复线索", screenNumber(data.leads?.all?.duplicate), true],
    ["去重线索", screenNumber(data.leads?.all?.valid), true]
  ];
  box.replaceChildren();
  for (const [label, value, hot] of tiles) {
    const tile = document.createElement("div");
    tile.className = "tile" + (hot ? " hot" : "");
    const number = document.createElement("strong");
    number.className = "tile-value";
    number.textContent = value;
    const name = document.createElement("span");
    name.className = "tile-label";
    name.textContent = label;
    tile.append(number, name);
    box.appendChild(tile);
  }
}

function renderScreenLeadCards(data) {
  const box = $("#screenLeadCards");
  if (!box) return;
  const all = data.leads?.all || {};
  const today = data.leads?.today || {};
  const cards = [
    ["总共线索/重复线索/有效线索", "Marketing Target", screenPair(all.total, all.duplicate) + "/" + screenNumber(all.valid), true],
    ["今日线索/重复线索/有效线索", "Marketing Target", screenPair(today.total, today.duplicate) + "/" + screenNumber(today.valid), false],
    ["当日置零", "Target Date", screenResetLabel(data), false]
  ];
  box.replaceChildren();
  for (const [title, sub, value, primary] of cards) {
    const card = document.createElement("div");
    card.className = "lead-card" + (primary ? " primary" : "");
    const heading = document.createElement("span");
    heading.className = "lead-title";
    heading.textContent = title;
    const note = document.createElement("span");
    note.className = "lead-sub";
    note.textContent = sub;
    const number = document.createElement("strong");
    number.className = "lead-value";
    number.textContent = value;
    const dots = document.createElement("span");
    dots.className = "lead-dots";
    dots.textContent = "····";
    card.append(heading, note, number, dots);
    box.appendChild(card);
  }
}

function renderScreenNotes(data) {
  const box = $("#screenNoteList");
  if (!box) return;
  const rows = [
    ["备", "备注", data.groupName || "—", true],
    ["在", "在线APP", screenNumber(data.accounts?.online), false],
    ["离", "离线APP", screenNumber(data.accounts?.offline), false],
    ["7", "超七天未登录APP", screenNumber(data.accounts?.idle7d), false]
  ];
  box.replaceChildren();
  for (const [icon, label, value, text] of rows) {
    const row = document.createElement("div");
    row.className = "note-row";
    const name = document.createElement("span");
    name.className = "note-label";
    const glyph = document.createElement("i");
    glyph.textContent = icon;
    name.append(glyph, document.createTextNode(label));
    const number = document.createElement("strong");
    number.className = "note-value" + (text ? " text" : "");
    number.textContent = value;
    row.append(name, number);
    box.appendChild(row);
  }
}

function renderScreenRows(data) {
  const body = $("#screenRows");
  if (!body) return;
  body.replaceChildren();
  const rows = data.rows || [];
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 8;
    cell.className = "screen-empty";
    cell.textContent = "还没有渠道账号";
    row.appendChild(cell);
    body.appendChild(row);
    return;
  }

  for (const account of rows) {
    const row = document.createElement("tr");

    const app = document.createElement("td");
    app.textContent = account.channelLabel || account.channel || "—";

    const avatarCell = document.createElement("td");
    const avatar = document.createElement("span");
    avatar.className = "screen-avatar " + (SCREEN_AVATAR_CLASS[account.channel] || "");
    avatar.textContent = SCREEN_CHANNEL_SHORT[account.channel] || "··";
    avatarCell.appendChild(avatar);

    const username = document.createElement("td");
    username.className = "screen-username-cell";
    const copyValue = account.username || account.promoteUrl || "";
    const usernameBtn = document.createElement("button");
    usernameBtn.type = "button";
    usernameBtn.className = "screen-username-btn";
    usernameBtn.textContent = account.username || account.nickname || account.label || "—";
    usernameBtn.title = "生成加号二维码";
    usernameBtn.addEventListener("click", () =>
      openAccountQr(account.id, usernameBtn.textContent, account.username || "")
    );
    username.appendChild(usernameBtn);
    if (copyValue) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "screen-copy-btn";
      copyBtn.textContent = "复制";
      copyBtn.title = `复制 ${copyValue}`;
      copyBtn.addEventListener("click", async event => {
        event.stopPropagation();
        const copied = await copyScreenText(copyValue);
        copyBtn.textContent = copied ? "已复制" : "复制失败";
        copyBtn.classList.toggle("is-done", copied);
        setTimeout(() => {
          copyBtn.textContent = "复制";
          copyBtn.classList.remove("is-done");
        }, 1500);
      });
      username.appendChild(copyBtn);
    }

    const nickname = document.createElement("td");
    nickname.textContent = account.nickname || account.label || "—";

    const note = document.createElement("td");
    note.textContent = account.groupName || "—";

    const duplicate = document.createElement("td");
    duplicate.textContent = screenPair(account.duplicateToday, account.duplicateTotal);

    const leads = document.createElement("td");
    leads.textContent = screenPair(account.leadsToday, account.leadsTotal);

    const statusCell = document.createElement("td");
    const status = document.createElement("span");
    status.className = "screen-status";
    const dot = document.createElement("i");
    if (account.online) {
      status.append(dot, document.createTextNode("在线"));
    } else if (account.loginRequired) {
      status.className = "screen-status pending";
      status.append(dot, document.createTextNode("待登录"));
    } else {
      status.className = "screen-status off";
      status.append(dot, document.createTextNode("离线"));
    }
    statusCell.appendChild(status);

    row.append(app, avatarCell, username, nickname, note, duplicate, leads, statusCell);
    body.appendChild(row);
  }
}

function renderScreenBoard(data) {
  screenState.data = data;
  const inviteTitle = $("#screenInviteTitle");
  if (inviteTitle) {
    inviteTitle.textContent = data.invite?.code
      ? `邀请码：${data.invite.code}`
      : data.role === "viewer"
        ? "邀请码：仅管理员可见"
        : "邀请码：未生成";
  }
  const gauge = $("#screenGaugeValue");
  if (gauge) gauge.textContent = screenPair(data.leads?.today?.total, data.leads?.today?.valid);
  renderScreenFeatures(data.features);
  renderScreenKpis(data);
  renderScreenTiles(data);
  renderScreenLeadCards(data);
  renderScreenNotes(data);
  renderScreenRows(data);
}

async function copyScreenText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const input = document.createElement("textarea");
    input.value = text;
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch {}
    input.remove();
    return copied;
  }
}

async function loadScreenBoard({ silent = false } = {}) {
  if (screenState.loading) return;
  screenState.loading = true;
  const loading = $("#screenLoading");
  if (!silent && loading) loading.hidden = false;
  try {
    const data = await api("/api/stats/screen");
    renderScreenBoard(data);
  } catch (error) {
    if (!silent) showToast(error.message, "error");
  } finally {
    screenState.loading = false;
    if (loading) loading.hidden = true;
  }
}

function openScreenBoard() {
  const board = $("#screenBoard");
  if (!board) return;
  board.hidden = false;
  document.body.classList.add("screen-open");
  startScreenClock();
  void loadScreenBoard();
  if (screenState.timer) clearInterval(screenState.timer);
  screenState.timer = setInterval(() => {
    if (board.hidden) return;
    void loadScreenBoard({ silent: true });
  }, SCREEN_REFRESH_MS);
}

function closeScreenBoard() {
  const board = $("#screenBoard");
  if (!board) return;
  board.hidden = true;
  document.body.classList.remove("screen-open");
  if (screenState.timer) {
    clearInterval(screenState.timer);
    screenState.timer = null;
  }
}

function initScreenBoard() {
  const board = $("#screenBoard");
  if (!board) return;
  $("#screenClose")?.addEventListener("click", closeScreenBoard);
  $("#screenDetailBtn")?.addEventListener("click", () => {
    closeScreenBoard();
    if (typeof openStatsModal === "function") openStatsModal();
  });
  document.addEventListener("keydown", event => {
    // 统计员只有大屏，按 Esc 也不能退回只读看板
    if (event.key !== "Escape" || board.hidden) return;
    if (document.body.classList.contains("viewer-only")) return;
    closeScreenBoard();
  });
  $("#viewerScreenBtn")?.addEventListener("click", openScreenBoard);
}

initScreenBoard();
