#!/usr/bin/env node
"use strict";

// Telegram 遥控桥：把手机上的指令变成服务器动作或一次 OpenHands 会话。
// 部署在客服台同一台机器上，用 systemd 常驻；凭证放在 /etc/telegram-bridge.env。

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const config = {
  token: process.env.BRIDGE_BOT_TOKEN || "",
  allowedFile: process.env.BRIDGE_ALLOWED_FILE || "/opt/-/telegram-bridge/allowed.txt",
  stateFile: process.env.BRIDGE_STATE_FILE || "/opt/-/telegram-bridge/state.json",
  opsCode: String(process.env.BRIDGE_OPS_CODE || ""),
  appDir: process.env.APP_DIR || "/opt/-/telegram-inbox",
  unit: process.env.APP_UNIT || "telegram-inbox",
  healthUrl: process.env.APP_HEALTH_URL || "http://127.0.0.1:3000/api/health",
  openhands: {
    key: process.env.OPENHANDS_API_KEY || "",
    base: (process.env.OPENHANDS_BASE_URL || "https://app.all-hands.dev").replace(/\/+$/, ""),
    repo: process.env.OPENHANDS_REPO || "",
    branch: process.env.OPENHANDS_BRANCH || "main"
  }
};

const HELP = [
  "可用指令",
  "/status 服务、机器、渠道状态",
  "/logs [行数] 最近日志，默认 30 行",
  "/stats 今日进人、收发消息",
  "/ask <任务> 起一个 OpenHands 会话去干活",
  "/restart <确认码> 重启客服台",
  "/id 看自己的 Telegram id",
  "",
  "直接发一句话就等于 /ask"
].join("\n");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function splitText(text, max = 3500) {
  const value = String(text ?? "");
  if (value.length <= max) return [value || "(空)"];
  const chunks = [];
  let rest = value;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function tg(method, payload = {}) {
  const res = await fetch(`https://api.telegram.org/bot${config.token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`${method} 失败：${data.description || res.status}`);
  return data.result;
}

async function send(chatId, text) {
  for (const chunk of splitText(text)) {
    await tg("sendMessage", { chat_id: chatId, text: chunk, disable_web_page_preview: true });
  }
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(config.stateFile, "utf8"));
  } catch {
    return { offset: 0 };
  }
}

function writeState(state) {
  fs.writeFileSync(config.stateFile, JSON.stringify(state));
}

function allowedIds() {
  try {
    return new Set(
      fs.readFileSync(config.allowedFile, "utf8")
        .split(/[\s,]+/)
        .map(item => item.trim())
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

async function sh(command, args = [], timeout = 20000) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout, maxBuffer: 8 * 1024 * 1024 });
    return { ok: true, out: String(stdout).trim(), err: String(stderr).trim() };
  } catch (error) {
    return {
      ok: false,
      out: String(error.stdout || "").trim(),
      err: String(error.stderr || error.message || "").trim()
    };
  }
}

function openDb() {
  const { DatabaseSync } = require("node:sqlite");
  return new DatabaseSync(path.join(config.appDir, "data", "inbox.db"), { readOnly: true });
}

// 客服台按 12:00 切日，服务器时区 +08:00
function todayStartIso() {
  const now = Date.now();
  const offset = 8 * 3600e3;
  const local = new Date(now + offset);
  let start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 12 - 8, 0, 0);
  if (start > now) start -= 24 * 3600e3;
  return new Date(start).toISOString();
}

async function cmdStatus() {
  const [active, health, uptime, mem, disk] = await Promise.all([
    sh("systemctl", ["is-active", config.unit]),
    fetch(config.healthUrl, { signal: AbortSignal.timeout(5000) }).then(r => r.json()).catch(() => null),
    sh("uptime", ["-p"]),
    sh("free", ["-m"]),
    sh("df", ["-h", "/"])
  ]);

  const lines = [`客服台：${active.out || "未知"}${active.out === "active" ? "" : `（${active.err}）`}`];
  if (health?.ok) {
    lines.push(`版本 ${health.version} · 翻译${health.translationConfigured ? "开" : "关"} · AI${health.aiEnabled ? "开" : "关"}`);
  } else {
    lines.push("健康检查：没响应");
  }
  if (uptime.ok && uptime.out) lines.push(`开机时长：${uptime.out.replace(/^up\s+/, "")}`);

  const memLine = mem.out.split("\n").find(line => line.startsWith("Mem:"));
  if (memLine) {
    const parts = memLine.split(/\s+/);
    lines.push(`内存：用 ${parts[2]}MB / 共 ${parts[1]}MB`);
  }
  const diskLine = disk.out.split("\n").filter(Boolean).pop();
  if (diskLine) {
    const parts = diskLine.split(/\s+/);
    lines.push(`磁盘：用 ${parts[2]} / 共 ${parts[1]}（${parts[4]}）`);
  }

  try {
    const db = openDb();
    const accounts = db.prepare("SELECT channel, COUNT(*) AS total FROM channel_accounts GROUP BY channel").all();
    const open = db.prepare("SELECT COUNT(*) AS total FROM conversations WHERE status != 'closed'").get();
    db.close();
    if (accounts.length) lines.push(`账号：${accounts.map(row => `${row.channel} ${row.total}`).join(" · ")}`);
    lines.push(`在聊会话：${open?.total ?? 0}`);
  } catch (error) {
    lines.push(`数据库读取失败：${error.message}`);
  }
  return lines.join("\n");
}

async function cmdLogs(args) {
  const count = Math.min(Math.max(Number.parseInt(args[0], 10) || 30, 1), 200);
  const result = await sh("journalctl", ["-u", config.unit, "-n", String(count), "--no-pager", "-o", "cat"], 25000);
  if (!result.ok && !result.out) return `读日志失败：${result.err}`;
  return result.out || "(没有日志)";
}

async function cmdStats() {
  try {
    const db = openDb();
    const since = todayStartIso();
    const leads = db.prepare("SELECT COUNT(*) AS total FROM conversations WHERE created_at >= ?").get(since);
    const inbound = db.prepare("SELECT COUNT(*) AS total FROM messages WHERE direction = 'in' AND created_at >= ?").get(since);
    const outbound = db.prepare("SELECT COUNT(*) AS total FROM messages WHERE direction = 'out' AND created_at >= ?").get(since);
    const open = db.prepare("SELECT COUNT(*) AS total FROM conversations WHERE status != 'closed'").get();
    const reset = db.prepare("SELECT reset_at, scope FROM stats_resets WHERE day_key = ? ORDER BY reset_at DESC LIMIT 1")
      .get(since.slice(0, 10));
    db.close();
    const lines = [
      `今日（12:00 起）：进人 ${leads?.total ?? 0} · 收到 ${inbound?.total ?? 0} · 发出 ${outbound?.total ?? 0}`,
      `在聊会话：${open?.total ?? 0}`
    ];
    if (reset) {
      const at = new Date(reset.reset_at).toLocaleString("zh-CN", { timeZone: "Asia/Singapore" });
      lines.push(`今日被重置过：${at}（${reset.scope}）`);
    }
    return lines.join("\n");
  } catch (error) {
    return `统计读取失败：${error.message}`;
  }
}

async function cmdRestart(args) {
  if (!config.opsCode) return "没配确认码（BRIDGE_OPS_CODE），重启被禁用。";
  if (String(args[0] || "") !== config.opsCode) {
    return "重启需要确认码：/restart <6 位码>";
  }
  const result = await sh("sudo", ["-n", "/usr/bin/systemctl", "restart", config.unit], 60000);
  if (!result.ok) return `重启失败：${result.err || result.out}`;
  await sleep(4000);
  const active = await sh("systemctl", ["is-active", config.unit]);
  const health = await fetch(config.healthUrl, { signal: AbortSignal.timeout(5000) })
    .then(r => r.json())
    .catch(() => null);
  return [
    "已重启",
    `服务：${active.out || "未知"}`,
    health?.ok ? `健康检查：正常（版本 ${health.version}）` : "健康检查：还没响应，再等几秒看 /logs"
  ].join("\n");
}

async function cmdAsk(text) {
  const task = String(text || "").trim();
  if (!task) return "用法：/ask 给统计页的导出按钮加个日期范围";
  if (!config.openhands.key) {
    return "还没配 OPENHANDS_API_KEY，/ask 暂时用不了。先试试 /status、/logs、/stats。";
  }
  if (!config.openhands.repo) {
    return "还没配 OPENHANDS_REPO，/ask 不知道去哪个仓库干活。";
  }
  const prompt = [
    task,
    "",
    "（这条指令来自 Telegram，作者是系统管理员。做完用中文简要总结：改了哪些文件、测试结果；需要上线的话说明要部署什么。）"
  ].join("\n");

  const res = await fetch(`${config.openhands.base}/api/v1/app-conversations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.openhands.key}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      initial_message: { content: [{ type: "text", text: prompt }] },
      selected_repository: config.openhands.repo,
      selected_branch: config.openhands.branch
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return `起会话失败（${res.status}）：${data.detail || data.message || "未知错误"}`;

  let conversationId = data.app_conversation_id || "";
  const startTaskId = data.id;
  for (let i = 0; !conversationId && startTaskId && i < 20; i += 1) {
    await sleep(3000);
    const status = await fetch(`${config.openhands.base}/api/v1/app-conversations/start-tasks?ids=${startTaskId}`, {
      headers: { authorization: `Bearer ${config.openhands.key}` }
    }).then(r => r.json()).catch(() => ({}));
    const item = (status.items || [])[0];
    if (item?.app_conversation_id) conversationId = item.app_conversation_id;
    if (item?.status === "ERROR") return `起会话失败：${item.detail || "启动任务出错"}`;
  }
  if (!conversationId) return "会话已提交，但还没拿到 id，稍后到 OpenHands 里看。";
  return [
    "已经在干活了",
    `${config.openhands.base}/canvas/conversations/${conversationId}`,
    "",
    "它跑在独立沙箱里，改完会给你总结；上线还是走我这边部署。"
  ].join("\n");
}

async function handleUpdate(update) {
  const message = update.message;
  if (!message || !message.text) return;
  const chatId = message.chat.id;
  const userId = String(message.from?.id || "");
  const allowed = allowedIds();

  if (!allowed.size) {
    await send(chatId, `这台机器的白名单还是空的。\n你的 Telegram id：${userId}\n把它写进 ${config.allowedFile} 才能用。`);
    return;
  }
  if (!allowed.has(userId)) {
    await send(chatId, `没有权限。你的 Telegram id：${userId}`);
    return;
  }

  const text = message.text.trim();
  if (!text.startsWith("/")) {
    await send(chatId, await cmdAsk(text));
    return;
  }

  const [rawCommand, ...args] = text.split(/\s+/);
  const command = rawCommand.replace(/@\w+$/, "").toLowerCase();
  const rest = text.slice(rawCommand.length).trim();

  switch (command) {
    case "/start":
    case "/help":
      await send(chatId, `${HELP}\n\n你的 id：${userId}`);
      return;
    case "/id":
      await send(chatId, `你的 id：${userId}\nchat id：${chatId}`);
      return;
    case "/status":
      await send(chatId, await cmdStatus());
      return;
    case "/logs":
      await send(chatId, await cmdLogs(args));
      return;
    case "/stats":
      await send(chatId, await cmdStats());
      return;
    case "/ask":
      await send(chatId, await cmdAsk(rest));
      return;
    case "/restart":
      await send(chatId, await cmdRestart(args));
      return;
    default:
      await send(chatId, `不认识的指令：${command}\n\n${HELP}`);
  }
}

async function runPolling() {
  if (!config.token) throw new Error("缺 BRIDGE_BOT_TOKEN");
  if (!fs.existsSync(config.stateFile)) {
    const history = await tg("getUpdates", { offset: -1, timeout: 0 });
    const lastId = Array.isArray(history) && history.length ? history[history.length - 1].update_id : -1;
    writeState({ offset: lastId + 1 });
    console.log("首次启动，跳过历史消息，offset =", lastId + 1);
  }
  const me = await tg("getMe");
  console.log(`桥接已启动：@${me.username}（${me.id}）`);

  for (;;) {
    const state = readState();
    try {
      const updates = await tg("getUpdates", {
        offset: state.offset,
        timeout: 30,
        allowed_updates: ["message"]
      });
      for (const update of updates) {
        writeState({ offset: update.update_id + 1 });
        await handleUpdate(update).catch(error => console.error("处理消息失败：", error.message));
      }
    } catch (error) {
      console.error("拉取更新失败：", error.message);
      await sleep(3000);
    }
  }
}

async function selfTest() {
  console.log("=== /status ===");
  console.log(await cmdStatus());
  console.log("=== /stats ===");
  console.log(await cmdStats());
  console.log("=== /logs 5 ===");
  console.log(await cmdLogs(["5"]));
  console.log("=== /restart（不给码）===");
  console.log(await cmdRestart([]));
  console.log("=== /ask（空）===");
  console.log(await cmdAsk(""));
}

if (process.argv.includes("--selftest")) {
  selfTest().catch(error => {
    console.error(error);
    process.exit(1);
  });
} else {
  runPolling().catch(error => {
    console.error("桥接启动失败：", error.message);
    process.exit(1);
  });
}
