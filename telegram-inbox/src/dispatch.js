const { audit } = require("./db");
const { getConversationById } = require("./store");
const { autoAssignConversation, readSettings } = require("./assignment");
const { nowIso, toConversationSummary } = require("./util");

const MINUTE = 60_000;

// 定时派单 + 超时升级：挂在运维巡检里每分钟跑一次，只看开着的开关
function createDispatchService({ db, config, logger, broadcaster, sendAlert, now = () => new Date() }) {
  function onlineIds() {
    try {
      return broadcaster?.onlineUserIds?.() || null;
    } catch {
      return null;
    }
  }

  function scopes() {
    const groups = db.prepare("SELECT id FROM groups WHERE active = 1").all().map(row => Number(row.id));
    return [null, ...groups];
  }

  function scopeClause(groupId) {
    return groupId ? "AND group_id = ?" : "AND group_id IS NULL";
  }

  function broadcastUpdate(id) {
    const row = getConversationById(db, id);
    if (!row) return;
    broadcaster?.broadcast({ type: "conversation.updated", conversation: toConversationSummary(row) });
  }

  // 「新会话自动派单」：等开关打开才动，分组按自己的策略
  function autoAssignPending() {
    const result = { assigned: 0, skipped: 0 };
    const online = onlineIds();
    for (const groupId of scopes()) {
      const settings = readSettings(db, config, groupId);
      if (!settings.enabled) continue;
      const rows = db.prepare(
        `SELECT id FROM conversations
         WHERE status = 'open' AND assignee_id IS NULL ${scopeClause(groupId)}
         ORDER BY COALESCE(last_message_at, created_at) ASC
         LIMIT 50`
      ).all(...(groupId ? [groupId] : []));
      for (const row of rows) {
        const agent = autoAssignConversation(db, row.id, config, {
          onlineIds: online,
          strictGroup: true
        });
        if (agent) {
          result.assigned += 1;
          broadcastUpdate(row.id);
        } else {
          result.skipped += 1;
        }
      }
    }
    if (result.assigned) logger?.info?.(`定时派单：派了 ${result.assigned} 个会话`);
    return result;
  }

  function escalationTarget(row, groupId, settings) {
    const current = Number(row.assignee_id);
    if (groupId) {
      const leader = db.prepare(
        `SELECT u.id, u.display_name FROM groups g
         JOIN users u ON u.id = g.leader_id
         WHERE g.id = ? AND u.active = 1`
      ).get(groupId);
      if (leader && Number(leader.id) !== current) return leader;
    }
    const online = onlineIds();
    const rows = db.prepare(
      `SELECT u.id, u.display_name,
              (SELECT COUNT(*) FROM conversations c
               WHERE c.assignee_id = u.id AND c.status != 'closed') AS active
       FROM users u
       WHERE u.active = 1 AND u.role = 'agent' AND u.group_id IS ?
       ORDER BY active ASC, u.id ASC`
    ).all(groupId);
    for (const candidate of rows) {
      if (Number(candidate.id) === current) continue;
      if (settings.onlineOnly && online && !online.has(Number(candidate.id))) continue;
      if (settings.maxActive && Number(candidate.active) >= settings.maxActive) continue;
      return candidate;
    }
    return null;
  }

  // 「超时升级」：派了人但 N 分钟没人回，转给组长并提醒
  async function escalateSilent(settings, groupId) {
    if (!settings.escalateMinutes) return 0;
    const cutoff = new Date(now().getTime() - settings.escalateMinutes * MINUTE).toISOString();
    const rows = db.prepare(
      `SELECT id, title, assignee_id, group_id, assigned_at FROM conversations
       WHERE status = 'open' AND assignee_id IS NOT NULL AND first_response_at IS NULL
         AND assigned_at IS NOT NULL AND assigned_at <= ? ${scopeClause(groupId)}
       ORDER BY assigned_at ASC
       LIMIT 20`
    ).all(cutoff, ...(groupId ? [groupId] : []));

    let escalated = 0;
    for (const row of rows) {
      const target = escalationTarget(row, groupId, settings);
      if (!target) {
        if (sendAlert) {
          await sendAlert(`⏰ 会话「${row.title}」超过 ${settings.escalateMinutes} 分钟没人回复，组里没有可转的人，请手动处理`).catch(() => {});
        }
        continue;
      }
      const stamp = nowIso();
      db.prepare("UPDATE conversations SET assignee_id = ?, assigned_at = ?, updated_at = ? WHERE id = ?")
        .run(target.id, stamp, stamp, row.id);
      audit(db, null, "conversation.escalated", "conversation", row.id, JSON.stringify({
        from: Number(row.assignee_id),
        to: Number(target.id),
        minutes: settings.escalateMinutes
      }));
      broadcastUpdate(row.id);
      const notice = {
        type: "dispatch.escalated",
        conversationId: Number(row.id),
        title: row.title,
        assigneeName: target.display_name
      };
      broadcaster?.broadcast(notice, Number(target.id));
      const leaderId = groupId
        ? Number(db.prepare("SELECT leader_id FROM groups WHERE id = ?").get(groupId)?.leader_id || 0)
        : 0;
      if (leaderId && leaderId !== Number(target.id)) broadcaster?.broadcast(notice, leaderId);
      escalated += 1;
      if (sendAlert) {
        await sendAlert(`⏰ 会话「${row.title}」超过 ${settings.escalateMinutes} 分钟没人回复，已转给 ${target.display_name}`).catch(() => {});
      }
    }
    return escalated;
  }

  async function sweep() {
    const result = { assigned: 0, escalated: 0 };
    try {
      result.assigned = autoAssignPending().assigned;
      for (const groupId of scopes()) {
        result.escalated += await escalateSilent(readSettings(db, config, groupId), groupId);
      }
    } catch (error) {
      logger?.error?.("派单巡检失败", error.message);
    }
    return result;
  }

  return { sweep, autoAssignPending };
}

module.exports = { createDispatchService };
