const path = require("node:path");
const { dayKey, rangeStart } = require("./day");
const { getSetting, setSetting } = require("./db");
const { runBackup: runDbBackup } = require("./backup");

const MINUTE = 60_000;
const BEIJING_OFFSET_MS = 8 * 60 * MINUTE;

function beijingHour(date) {
  return new Date(date.getTime() + BEIJING_OFFSET_MS).getUTCHours();
}

function formatBeijing(date) {
  return `${new Date(date.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ")}（北京时间）`;
}

function createOpsService({
  db,
  config,
  logger,
  broadcaster,
  accounts,
  admin,
  store,
  fetchImpl = globalThis.fetch,
  now = () => new Date()
}) {
  const alerts = new Map();
  const pending = new Map();
  let timer = null;
  let running = false;

  const chatId = String(config.opsChatId || "").trim();
  const graceMs = Math.max(Number(config.alertGraceMinutes) || 2, 0) * MINUTE;
  const renotifyMs = Math.max(Number(config.alertRenotifyMinutes) || 30, 1) * MINUTE;
  const backupDir = config.backupDir || path.join(config.dataDir, "backups");

  function botToken() {
    const rows = db.prepare(
      "SELECT credentials_json FROM channel_accounts WHERE channel = 'telegram_bot' ORDER BY id ASC"
    ).all();
    for (const row of rows) {
      try {
        const token = String(JSON.parse(row.credentials_json || "{}").token || "").trim();
        if (token) return token;
      } catch {}
    }
    return "";
  }

  async function send(text) {
    if (!chatId) return { sent: false, reason: "未配置 OPS_TELEGRAM_CHAT_ID" };
    const token = botToken();
    if (!token) return { sent: false, reason: "账号池里没有可用的 Telegram Bot Token" };
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        logger?.warn(`运维通知发送失败：HTTP ${response.status} ${body.slice(0, 200)}`);
        return { sent: false, reason: `Telegram 返回 ${response.status}` };
      }
      return { sent: true };
    } catch (error) {
      logger?.warn("运维通知发送失败", error.message);
      return { sent: false, reason: error.message };
    }
  }

  function accountProblems() {
    if (!accounts?.enabled) return [];
    const problems = [];
    for (const account of accounts.list({ id: 0, role: "super_admin" })) {
      if (!account.available) continue;
      const status = account.status || {};
      const label = account.label || account.channelLabel || `账号 #${account.id}`;
      if (account.channel === "telegram_bot") {
        if (!status.configured) continue;
        if (status.error) {
          problems.push({ key: `account:${account.id}`, message: `机器人 ${label} 连接失败：${status.error}` });
        } else if (!status.running) {
          problems.push({ key: `account:${account.id}`, message: `机器人 ${label} 已停止收消息` });
        }
        continue;
      }
      if (account.channel !== "telegram_user" && account.channel !== "whatsapp_web") continue;
      if (!status.configured) continue;
      if (status.error) {
        problems.push({ key: `account:${account.id}`, message: `${label} 掉线：${status.error}` });
      } else if (!status.running) {
        problems.push({ key: `account:${account.id}`, message: `${label} 掉线，当前收不到客户消息` });
      }
    }
    return problems;
  }

  async function checkHealth() {
    const problems = new Map(accountProblems().map(item => [item.key, item]));
    const stamp = now().getTime();

    for (const [key, problem] of problems) {
      if (!pending.has(key)) pending.set(key, stamp);
      const alert = alerts.get(key);
      const firstSeen = pending.get(key);
      if (!alert && stamp - firstSeen >= graceMs) {
        const raised = {
          key,
          message: problem.message,
          since: new Date(firstSeen).toISOString()
        };
        raised.notifiedAt = stamp;
        alerts.set(key, raised);
        broadcaster?.broadcast({ type: "alert.raised", alert: publicAlert(raised) });
        await send(`⚠️ 客服台告警\n${problem.message}\n时间：${formatBeijing(now())}`);
      } else if (alert && stamp - alert.notifiedAt >= renotifyMs) {
        alert.message = problem.message;
        alert.notifiedAt = stamp;
        await send(`⚠️ 仍未恢复\n${problem.message}\n已持续 ${Math.round((stamp - firstSeen) / MINUTE)} 分钟`);
      }
    }

    for (const [key, alert] of [...alerts]) {
      if (problems.has(key)) continue;
      alerts.delete(key);
      pending.delete(key);
      broadcaster?.broadcast({ type: "alert.cleared", key });
      await send(`✅ 已恢复\n${alert.message}`);
    }

    for (const key of [...pending.keys()]) {
      if (!problems.has(key)) pending.delete(key);
    }
  }

  function publicAlert(alert) {
    return { key: alert.key, message: alert.message, since: alert.since };
  }

  function currentAlerts() {
    return [...alerts.values()].map(publicAlert);
  }

  function ticketNumbers() {
    const startIso = rangeStart(1, now(), config.dayStartHour).toISOString();
    const rows = db.prepare("SELECT status, COUNT(*) AS c FROM tickets GROUP BY status").all();
    const byStatus = {};
    for (const row of rows) byStatus[row.status] = Number(row.c || 0);
    const resolved = db.prepare(
      "SELECT COUNT(*) AS c FROM tickets WHERE resolved_at IS NOT NULL AND resolved_at >= ?"
    ).get(startIso);
    return {
      open: (byStatus.open || 0) + (byStatus.pending || 0),
      resolvedToday: Number(resolved?.c || 0)
    };
  }

  function buildReport() {
    const hour = config.dayStartHour;
    const stats = store.getStats(db, 2, {
      dayStartHour: hour,
      slaFirstResponseMinutes: config.slaFirstResponseMinutes
    });
    const day = stats.daily?.[0] || { date: "", newConversations: 0 };
    const team = store.getTeamDailyStats(db, 2, { dayStartHour: hour });
    const teamDay = team.daily?.[0] || { team: {}, employees: [] };
    const leads = store.getLeadStats(db, 1, { dayStartHour: hour });
    const tickets = ticketNumbers();

    const lines = [
      `📊 客服台日报（统计日 ${day.date}，12:00 起算）`,
      "",
      `进人：${teamDay.team?.newContacts ?? 0} 个联系人`,
      `有效聊天：${teamDay.team?.effectiveContacts ?? 0} 个联系人`,
      `新线索：${leads.total} 条（重复 ${leads.duplicate} 条）`,
      `平均首响：${stats.totals.avgFirstResponseMinutes ?? "—"} 分钟`,
      `SLA 超时：${stats.totals.slaBreaches || 0} 个会话`,
      `未关闭会话：${(stats.totals.open || 0) + (stats.totals.pending || 0)} 个（未分配 ${stats.totals.unassigned || 0} 个）`,
      `工单：未关闭 ${tickets.open} 个，今日解决 ${tickets.resolvedToday} 个`
    ];

    const ranked = (teamDay.employees || [])
      .filter(item => item.newContacts || item.effectiveContacts)
      .sort((left, right) => right.newContacts - left.newContacts || right.effectiveContacts - left.effectiveContacts)
      .slice(0, 5);
    if (ranked.length) {
      lines.push("", "客服排名（进人 / 有效）：");
      ranked.forEach((item, index) => {
        lines.push(`${index + 1}. ${item.displayName || item.username}  ${item.newContacts} / ${item.effectiveContacts}`);
      });
    }

    const idle = (teamDay.employees || []).filter(item => !item.newContacts && !item.effectiveContacts);
    if (idle.length) {
      lines.push("", `零进人客服：${idle.map(item => item.displayName || item.username).join("、")}`);
    }

    return lines.join("\n");
  }

  function dayKeyFor(hour) {
    return dayKey(now(), hour);
  }

  async function runDailyReport() {
    const key = dayKeyFor(config.dayStartHour);
    if (getSetting(db, "ops.report_day", "") === key) return null;
    const text = buildReport();
    const result = await send(text);
    setSetting(db, "ops.report_day", key);
    logger?.info(`已推送日报（统计日 ${key}）：${result.sent ? "已发送" : result.reason}`);
    return { key, ...result };
  }

  async function runDailyBackup() {
    const key = dayKeyFor(config.backupHour);
    if (getSetting(db, "ops.backup_day", "") === key) return null;
    const result = runDbBackup({
      dbPath: config.dbPath,
      backupDir,
      keepDays: config.backupKeepDays,
      now: now()
    });
    setSetting(db, "ops.backup_day", key);
    logger?.info(`自动备份完成：${result.target}`);
    if (result.removed.length) logger?.info(`已清理旧备份 ${result.removed.length} 个`);
    return result;
  }

  async function runCleanup() {
    const local = dayKey(now(), 0);
    const month = local.slice(0, 7);
    const dayOfMonth = Number(local.slice(8, 10));
    if (dayOfMonth < Math.max(Number(config.cleanupDay) || 1, 1)) return null;
    if (getSetting(db, "ops.cleanup_month", "") === month) return null;
    const result = admin.cleanupOldMessages({
      days: config.messageRetentionDays,
      dryRun: false
    });
    setSetting(db, "ops.cleanup_month", month);
    const removed = Number(result?.deleted ?? result?.removed ?? 0);
    logger?.info(`自动清理旧消息：删除 ${removed} 条（保留 ${config.messageRetentionDays} 天）`);
    await send(`🧹 已自动清理 ${removed} 条超过 ${config.messageRetentionDays} 天的旧消息`);
    return result;
  }

  async function runScheduled() {
    const tasks = [];
    if (config.autoBackup && beijingHour(now()) >= config.backupHour) {
      tasks.push(["backup", () => runDailyBackup()]);
    }
    if (config.dailyReport && beijingHour(now()) >= config.reportHour) {
      tasks.push(["report", () => runDailyReport()]);
    }
    if (config.autoCleanup) {
      tasks.push(["cleanup", () => runCleanup()]);
    }
    for (const [name, task] of tasks) {
      try {
        await task();
      } catch (error) {
        logger?.error(`定时任务 ${name} 执行失败`, error.message);
      }
    }
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      await checkHealth();
      await runScheduled();
    } catch (error) {
      logger?.error("运维巡检失败", error.message);
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      tick().catch(error => logger?.error("运维巡检异常", error.message));
    }, Math.max(Number(config.opsIntervalMs) || MINUTE, 10_000));
    timer.unref?.();
    tick().catch(error => logger?.error("运维巡检异常", error.message));
    logger?.info(`运维巡检已启动：告警${chatId ? `通知到 ${chatId}` : "仅站内提示"}，日报 ${config.reportHour}:00，备份 ${config.backupHour}:00`);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    start,
    stop,
    tick,
    checkHealth,
    currentAlerts,
    buildReport,
    runBackup: runDailyBackup,
    runDailyReport,
    runCleanup,
    send,
    async sendTest() {
      const result = await send(`🔔 客服台通知测试\n时间：${formatBeijing(now())}`);
      return result;
    }
  };
}

module.exports = { createOpsService };
