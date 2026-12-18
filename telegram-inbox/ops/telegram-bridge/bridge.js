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
  agentPython: process.env.AGENT_PYTHON || "/opt/-/agent/venv/bin/python",
  agentRunner: process.env.AGENT_RUNNER || "/opt/-/agent/run.py",
  agentEnvFile: process.env.AGENT_ENV_FILE || "/opt/-/agent/agent.env",
  agentWorkspace: process.env.AGENT_WORKSPACE || "/opt/-/agent/app/telegram-inbox",
  agentRunsDir: process.env.AGENT_RUNS_DIR || "/opt/-/agent/runs",
  backupDir: process.env.BACKUP_DIR || "/opt/-/backups",
  askTimeoutMs: Number(process.env.AGENT_TIMEOUT_MS || 20 * 60 * 1000),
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
  "/ask <任务> 让服务器上的 agent 改代码（会跑测试）",
  "/deploy <确认码> 部署（默认只部署已合并到远端的代码；加 force 强制用当前工作区）",
  "/restart <确认码> 只重启，不动代码",
  "/id 看自己的 Telegram id",
  "",
  "直接发一句话就等于 /ask"
].join("\n");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 同一个工作区不能并发跑两个 agent，/ask 和 /deploy 互斥
let agentBusy = false;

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
      killed: error.killed === true || error.signal != null,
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

// agent.env 是 640 agent:agent，桥接读不了，改用 agent 身份问一句
async function agentStatus() {
  const result = await sh(
    "sudo",
    ["-n", "-u", "agent", config.agentPython, config.agentRunner, "--status"],
    20000
  );
  if (!result.ok) {
    console.error("agent 状态查询失败：", result.err || result.out);
    return "unknown";
  }
  return result.out.trim() === "configured" ? "configured" : "unconfigured";
}

async function cmdAsk(text) {
  const task = String(text || "").trim();
  if (!task) return "用法：/ask 给统计页的导出按钮加个日期范围";
  const status = await agentStatus();
  if (status === "unknown") {
    return "查不到 agent 状态：sudo 或 python 有问题，去看 journalctl -u telegram-bridge。";
  }
  if (status !== "configured") {
    return `本机 agent 还没配模型：把 LLM_MODEL / LLM_API_KEY 写进 ${config.agentEnvFile} 再试。`;
  }

  const taskFile = path.join("/tmp", `tb-task-${Date.now()}.txt`);
  fs.writeFileSync(taskFile, task, { mode: 0o644 });
  try {
    const result = await sh(
      "sudo",
      ["-n", "-u", "agent", config.agentPython, config.agentRunner, "--task-file", taskFile],
      config.askTimeoutMs
    );
    if (result.ok) {
      const marker = "===SUMMARY===";
      const index = result.out.lastIndexOf(marker);
      if (index >= 0) return result.out.slice(index + marker.length).trim() || "(agent 没给总结)";
      return (result.out || "(agent 没有输出)").slice(-3000);
    }
    if (result.killed) {
      return `跑了 ${Math.round(config.askTimeoutMs / 60000)} 分钟还没结束，已掐掉。日志在 ${config.agentRunsDir}。`;
    }
    return `跑挂了：\n${(result.err || result.out || "没有输出").slice(-3000)}`;
  } finally {
    try {
      fs.unlinkSync(taskFile);
    } catch {
      /* 临时文件删不掉不影响结果 */
    }
  }
}

async function workspaceState(apply = false) {
  const args = ["-n", "-u", "agent", config.agentPython, config.agentRunner, "--sync"];
  if (apply) args.push("--apply");
  const result = await sh("sudo", args, 90000);
  if (!result.ok) return { error: (result.err || result.out || "读不到工作区状态").slice(-300) };
  const lines = (result.out || "").trim().split("\n");
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return { error: `工作区状态解析失败：${(result.out || "").slice(-200)}` };
  }
}

async function cmdDeploy(args) {
  if (!config.opsCode) return "没配确认码（BRIDGE_OPS_CODE），部署被禁用。";
  if (String(args[0] || "") !== config.opsCode) return "部署需要确认码：/deploy <6 位码>";

  const force = String(args[1] || "") === "force";
  let state = await workspaceState();
  if (state.error) return `没部署：${state.error}`;
  if (!force) {
    if (state.fetchError) return `没部署：拉取远端失败（${state.fetchError}）`;
    if (state.dirty) {
      return `没部署：工作区有 ${state.dirty} 个未提交改动（可能有任务还在跑，或者上次改完没提交）。
先让 agent 改完并提交，或 /deploy ${config.opsCode} force 强行上线。`;
    }
    if (!state.sameTree && state.ahead === 0) {
      // 只是落后远端：快进到合并后的代码，不会丢东西
      state = await workspaceState(true);
      if (state.error) return `没部署：${state.error}`;
    }
    if (!state.sameTree) {
      return `没部署：工作区有 ${state.ahead} 个提交还没合并到 ${state.target}。
先去 GitHub 合并 PR，再 /deploy。要强行上线当前代码：/deploy ${config.opsCode} force`;
    }
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const backup = path.join(config.backupDir, `deploy-${stamp}`);
  const steps = [];

  async function rollback(reason) {
    await sh("rsync", ["-a", `${backup}/src/`, `${config.appDir}/src/`], 60000);
    await sh("rsync", ["-a", `${backup}/public/`, `${config.appDir}/public/`], 60000);
    await sh("cp", ["-a", `${backup}/server.js`, `${config.appDir}/server.js`]);
    await sh("cp", ["-a", `${backup}/package.json`, `${config.appDir}/package.json`]);
    await sh("sudo", ["-n", "/usr/bin/systemctl", "restart", config.unit], 60000);
    await sleep(5000);
    const health = await fetch(config.healthUrl, { signal: AbortSignal.timeout(5000) })
      .then(r => r.json())
      .catch(() => null);
    return `${reason}

已回滚到部署前（${backup}）
服务：${health?.ok ? "正常" : "还没起来，看 /logs"}`;
  }

  await sh("mkdir", ["-p", backup]);
  const copied = await sh(
    "cp",
    ["-a", ...["src", "public", "scripts", "server.js", "package.json"].map(name => path.join(config.appDir, name)), backup],
    120000
  );
  if (!copied.ok) return `备份失败，没敢动生产：${copied.err || copied.out}`;
  steps.push(`备份 ${backup}`);

  // src 是纯代码，多出来的文件要删掉；public 里有人手动放的资源（比如 qr-*.png），不能 --delete
  const syncs = [
    ["-a", "--delete", "--exclude", "downloads", `${config.agentWorkspace}/src/`, `${config.appDir}/src/`],
    ["-a", "--delete", `${config.agentWorkspace}/scripts/`, `${config.appDir}/scripts/`],
    ["-a", "--exclude", "downloads", `${config.agentWorkspace}/public/`, `${config.appDir}/public/`],
    ["-a", `${config.agentWorkspace}/server.js`, `${config.appDir}/server.js`],
    ["-a", `${config.agentWorkspace}/package.json`, `${config.appDir}/package.json`]
  ];
  for (const argv of syncs) {
    const result = await sh("rsync", argv, 120000);
    if (!result.ok) return rollback(`同步失败：${result.err || result.out}`);
  }
  steps.push(`代码已同步（${state.head.slice(0, 7)}${force ? "，强制" : ""}）`);

  const lockSame = await sh("cmp", [
    "-s",
    `${config.agentWorkspace}/package-lock.json`,
    `${config.appDir}/package-lock.json`
  ]);
  if (!lockSame.ok) {
    const install = await sh("/usr/bin/npm", ["ci", "--no-audit", "--no-fund"], 300000);
    if (!install.ok) return rollback(`依赖安装失败：${(install.err || install.out).slice(-800)}`);
    await sh("cp", ["-a", `${config.agentWorkspace}/package-lock.json`, `${config.appDir}/package-lock.json`]);
    steps.push("依赖已重装");
  }

  const restart = await sh("sudo", ["-n", "/usr/bin/systemctl", "restart", config.unit], 60000);
  if (!restart.ok) return rollback(`重启失败：${restart.err || restart.out}`);
  await sleep(5000);
  const health = await fetch(config.healthUrl, { signal: AbortSignal.timeout(5000) })
    .then(r => r.json())
    .catch(() => null);
  if (!health?.ok) return rollback("重启后健康检查没通过");
  steps.push(`健康检查正常（版本 ${health.version}）`);
  return ["已部署", ...steps].join("\n");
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
    case "/ask": {
      if (agentBusy) {
        await send(chatId, "上一个任务还在跑，等它结束再发。");
        return;
      }
      agentBusy = true;
      try {
        await send(chatId, "收到，开始干活。跑完我把结果发你（长任务最多 20 分钟）。");
        await send(chatId, await cmdAsk(rest));
      } finally {
        agentBusy = false;
      }
      return;
    }
    case "/deploy": {
      if (agentBusy) {
        await send(chatId, "有任务在跑，等它结束再部署。");
        return;
      }
      agentBusy = true;
      try {
        await send(chatId, "开始部署，先备份再同步。");
        await send(chatId, await cmdDeploy(args));
      } finally {
        agentBusy = false;
      }
      return;
    }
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
        handleUpdate(update).catch(error => console.error("处理消息失败：", error.message));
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
  console.log("=== /ask 模型是否配好 ===");
  console.log(await agentStatus());
  console.log("=== /deploy（不给码）===");
  console.log(await cmdDeploy([]));
}

const argv = process.argv.slice(2);

if (argv.includes("--selftest")) {
  selfTest().catch(error => {
    console.error(error);
    process.exit(1);
  });
} else if (argv[0] === "--deploy") {
  cmdDeploy(argv.slice(1)).then(text => console.log(text)).catch(error => {
    console.error(error);
    process.exit(1);
  });
} else if (argv[0] === "--ask") {
  cmdAsk(argv.slice(1).join(" ")).then(text => console.log(text)).catch(error => {
    console.error(error);
    process.exit(1);
  });
} else {
  runPolling().catch(error => {
    console.error("桥接启动失败：", error.message);
    process.exit(1);
  });
}
