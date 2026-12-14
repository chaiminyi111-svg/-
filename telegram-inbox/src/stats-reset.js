const { dayKey } = require("./day");
const { nowIso } = require("./util");

// 「重置当日统计」不改任何消息或会话，只在 stats_resets 里记一条
// "今天从这一刻重新计数"，统计查询再把今天这一段的起点往后挪。
// 记录按 day_key 命中，跨天自动失效，不需要定时清理。

function normalizeScope(scope, scopeId) {
  if (scope === "group") {
    const id = Number(scopeId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return { scope: "group", scopeId: id };
  }
  return { scope: "all", scopeId: 0 };
}

function currentReset(db, { scope = "all", scopeId = 0, dayStartHour = 12, now = new Date() } = {}) {
  const key = dayKey(now, dayStartHour);
  const row = db.prepare(
    `SELECT r.*, u.display_name AS user_name, u.username AS user_username
       FROM stats_resets r
       LEFT JOIN users u ON u.id = r.reset_by
      WHERE r.day_key = ?
        AND (r.scope = 'all' OR (r.scope = 'group' AND r.scope_id = ?))
      ORDER BY r.reset_at DESC
      LIMIT 1`
  ).get(key, scope === "group" ? Number(scopeId) || 0 : 0);
  if (!row) return null;
  return {
    scope: row.scope,
    groupId: row.scope === "group" ? Number(row.scope_id) : null,
    dayKey: row.day_key,
    resetAt: row.reset_at,
    byUserId: row.reset_by ? Number(row.reset_by) : null,
    byName: row.user_name || row.user_username || ""
  };
}

function resetToday(db, { scope = "all", scopeId = 0, userId = null, dayStartHour = 12, now = new Date() } = {}) {
  const normalized = normalizeScope(scope, scopeId);
  if (!normalized) throw Object.assign(new Error("分组不存在"), { code: "INVALID" });
  const at = nowIso();
  const key = dayKey(now, dayStartHour);
  db.prepare(
    `INSERT INTO stats_resets (scope, scope_id, day_key, reset_at, reset_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope, scope_id, day_key)
     DO UPDATE SET reset_at = excluded.reset_at, reset_by = excluded.reset_by`
  ).run(normalized.scope, normalized.scopeId, key, at, userId || null, at);
  return currentReset(db, { ...normalized, dayStartHour, now });
}

module.exports = { currentReset, resetToday };
