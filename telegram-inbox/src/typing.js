// 「谁正在回复这个客户」——只放内存：进程重启就清空，不需要落库。
// 前端在输入框里打字时每隔几秒发一次心跳，超过 ttl 没续就自动过期。
function createTypingTracker({ ttlMs = 12000 } = {}) {
  const byConversation = new Map();

  function prune(conversationId, now) {
    const entries = byConversation.get(conversationId);
    if (!entries) return;
    for (const [userId, entry] of entries) {
      if (entry.until <= now) entries.delete(userId);
    }
    if (!entries.size) byConversation.delete(conversationId);
  }

  return {
    ttlMs,
    mark(conversationId, user, now = Date.now()) {
      const id = Number(conversationId);
      const userId = Number(user?.id);
      if (!id || !userId) return null;
      let entries = byConversation.get(id);
      if (!entries) {
        entries = new Map();
        byConversation.set(id, entries);
      }
      const entry = {
        userId,
        displayName: user.displayName || user.username || `#${userId}`,
        until: now + ttlMs
      };
      entries.set(userId, entry);
      return entry;
    },
    clear(conversationId, userId) {
      const id = Number(conversationId);
      const entries = byConversation.get(id);
      if (!entries) return false;
      const removed = entries.delete(Number(userId));
      if (!entries.size) byConversation.delete(id);
      return removed;
    },
    // 页面关掉/断网：这个人所有会话的「正在回复」都要撤掉
    clearUser(userId, now = Date.now()) {
      const id = Number(userId);
      const cleared = [];
      for (const [conversationId, entries] of byConversation) {
        if (!entries.has(id)) continue;
        entries.delete(id);
        cleared.push(conversationId);
        if (!entries.size) byConversation.delete(conversationId);
      }
      return cleared;
    },
    active(conversationId, now = Date.now()) {
      const id = Number(conversationId);
      prune(id, now);
      return [...(byConversation.get(id)?.values() || [])];
    },
    // 过期的那批，返回 [{conversationId, userId, displayName}] 好让上层广播撤销
    sweep(now = Date.now()) {
      const expired = [];
      for (const [conversationId, entries] of byConversation) {
        for (const [userId, entry] of entries) {
          if (entry.until <= now) {
            expired.push({ conversationId, userId, displayName: entry.displayName });
          }
        }
        prune(conversationId, now);
      }
      return expired;
    },
    snapshot(now = Date.now()) {
      const result = [];
      for (const conversationId of [...byConversation.keys()]) {
        for (const entry of this.active(conversationId, now)) {
          result.push({ conversationId, ...entry });
        }
      }
      return result;
    }
  };
}

module.exports = { createTypingTracker };
