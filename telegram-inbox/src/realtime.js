function createBroadcaster(logger) {
  const clients = new Set();

  const heartbeat = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(": ping\n\n");
      } catch {
        clients.delete(res);
      }
    }
  }, 25000);
  heartbeat.unref?.();

  return {
    add(res, user = null) {
      res.__user = user;
      clients.add(res);
    },
    remove(res) {
      clients.delete(res);
    },
    broadcast(event, targetUserId = null) {
      const payload = `data: ${JSON.stringify(event)}\n\n`;
      for (const res of clients) {
        const user = res.__user;
        if (targetUserId !== null && user?.id !== targetUserId) continue;
        if (targetUserId === null && user && user.role !== "admin" && user.role !== "super_admin") {
          const assigneeId = event.conversation
            ? event.conversation.assigneeId
            : event.assigneeId;
          if (assigneeId !== user.id) continue;
        }
        try {
          res.write(payload);
        } catch (error) {
          clients.delete(res);
          logger?.warn("SSE 客户端写入失败", error.message);
        }
      }
    },
    broadcastToAgents(event, exceptUserId = null) {
      const payload = `data: ${JSON.stringify(event)}\n\n`;
      for (const res of clients) {
        const user = res.__user;
        if (user?.role !== "agent" || user.id === exceptUserId) continue;
        try {
          res.write(payload);
        } catch (error) {
          clients.delete(res);
          logger?.warn("SSE 客户端写入失败", error.message);
        }
      }
    },
    // 在线名单：同一个人开多个标签页只算一次
    onlineUsers() {
      const byId = new Map();
      for (const res of clients) {
        const user = res.__user;
        const id = Number(user?.id);
        if (!id || byId.has(id)) continue;
        byId.set(id, {
          id,
          displayName: user.displayName || user.username || `#${id}`,
          role: user.role || "agent",
          groupId: user.groupId || null
        });
      }
      return [...byId.values()];
    },
    // 在线人数这类事件跟会话无关，不能按 assignee 过滤，所有人一起收
    broadcastAll(event) {
      const payload = `data: ${JSON.stringify(event)}\n\n`;
      for (const res of clients) {
        try {
          res.write(payload);
        } catch (error) {
          clients.delete(res);
          logger?.warn("SSE 客户端写入失败", error.message);
        }
      }
    },
    // 在线 = 至少有一条 SSE 长连接还开着（页面关掉/断网会随心跳清理）
    onlineUserIds() {
      const ids = new Set();
      for (const res of clients) {
        const id = Number(res.__user?.id);
        if (id) ids.add(id);
      }
      return ids;
    },
    close() {
      clearInterval(heartbeat);
      for (const res of clients) {
        try {
          res.end();
        } catch {}
      }
      clients.clear();
    },
    get size() {
      return clients.size;
    }
  };
}

module.exports = { createBroadcaster };
