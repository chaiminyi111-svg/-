const MINUTE = 60_000;

// 个人号掉线后不会自己重连，Telegram 网络一抖就永久失联，只能靠外部定时拉起
function createWatchdog({
  config = {},
  logger,
  accounts,
  fetchImpl = globalThis.fetch,
  intervalMs = MINUTE,
  alertAfter = 3,
  renotifyMs = 60 * MINUTE,
  egressIntervalMs = 30 * MINUTE
}) {
  const revivedCounts = new Map();
  const notifiedAt = new Map();
  let timer = null;
  let ticking = false;
  let lastEgressAt = 0;

  function alertConfig() {
    const token = String(config.telegramToken || "").trim();
    const chatId = String(config.opsChatId || "").trim();
    return { token, chatId };
  }

  async function notify(text) {
    const { token, chatId } = alertConfig();
    if (!token || !chatId) {
      logger?.warn(`看门狗告警（未配置 Bot Token / OPS_TELEGRAM_CHAT_ID，仅记录）：${text.replace(/\n/g, " ")}`);
      return false;
    }
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
      });
      if (response && response.ok === false) {
        logger?.warn("看门狗告警发送失败", `HTTP ${response.status}`);
        return false;
      }
      return true;
    } catch (error) {
      logger?.warn("看门狗告警发送失败", error?.message || String(error));
      return false;
    }
  }

  function shouldRenotify(key, now) {
    const last = notifiedAt.get(key) || 0;
    if (now - last < renotifyMs) return false;
    notifiedAt.set(key, now);
    return true;
  }

  async function tick() {
    if (ticking || !accounts?.enabled || typeof accounts.reviveStalled !== "function") return;
    ticking = true;
    const now = Date.now();
    try {
      const { revived = [], stuck = [] } = (await accounts.reviveStalled()) || {};
      const seen = new Set();

      for (const item of revived) {
        seen.add(item.id);
        const count = (revivedCounts.get(item.id) || 0) + 1;
        revivedCounts.set(item.id, count);
        logger?.warn(`看门狗：${item.label} 未连接，第 ${count} 次自动重连`);
        if (count >= alertAfter && shouldRenotify(`revive:${item.id}`, now)) {
          await notify(
            `⚠️ ailis 账号反复掉线\n${item.label} 已连续 ${count} 次自动重连仍未恢复\n最近错误：${item.error || "无"}`
          );
        }
      }

      for (const item of stuck) {
        seen.add(item.id);
        revivedCounts.delete(item.id);
        if (!shouldRenotify(`stuck:${item.id}`, now)) continue;
        logger?.error(`看门狗：${item.label} 需要人工重新登录`, item.error);
        await notify(
          `🚨 ailis 账号需要人工处理\n${item.label} 掉线且无法自动恢复（${item.error || "未知原因"}）\n请到后台「账号池」重新扫码登录。`
        );
      }

      // 出口 IP 漂移：代理被限流、被换节点都会导致这个号"换了个城市登录"
      if (typeof accounts.checkProxyEgress === "function" && now - lastEgressAt >= egressIntervalMs) {
        lastEgressAt = now;
        const moved = (await accounts.checkProxyEgress()) || [];
        for (const item of moved) {
          logger?.warn(`看门狗：${item.label} 出口 IP 变化 ${item.from} → ${item.to}`);
          if (!shouldRenotify(`egress:${item.id}`, now)) continue;
          await notify(
            `⚠️ ailis 账号出口 IP 变了\n${item.label}：${item.from} → ${item.to}${item.country ? `（${item.country}）` : ""}\n同一个号 IP 跳变容易触发验证，请检查代理是否换了出口或被限流。`
          );
        }
      }

      for (const id of [...revivedCounts.keys()]) {
        if (!seen.has(id)) revivedCounts.delete(id);
      }
      for (const key of [...notifiedAt.keys()]) {
        const id = Number(key.split(":")[1]);
        if (!seen.has(id)) notifiedAt.delete(key);
      }
    } catch (error) {
      logger?.error("看门狗检查失败", error?.message || String(error));
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      tick().catch(() => {});
    }, intervalMs);
    timer.unref?.();
    logger?.info(`看门狗已启动：每 ${Math.round(intervalMs / 1000)} 秒检查个人号连接`);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick };
}

module.exports = { createWatchdog };
