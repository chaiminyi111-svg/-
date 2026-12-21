const {
  messagePreview,
  nowIso,
  toConversationSummary,
  toPublicMessage,
  toPublicAiSuggestion,
  toCannedReply
} = require("./util");
const { dayKey, rangeStart, sqlDay } = require("./day");
const { duplicateConversationIds } = require("./duplicates");

const CONVERSATION_SELECT = `
  SELECT c.*,
         u.display_name AS assignee_display_name,
         u.username AS assignee_username,
         u.ai_allowed AS assignee_ai_allowed,
         u.ai_enabled AS assignee_ai_enabled,
         u.ai_mode AS assignee_ai_mode,
         a.label AS account_label,
         a.owner_id AS account_owner_id,
         a.display_name AS account_display_name,
         a.default_region AS account_default_region,
         ao.display_name AS account_owner_name,
         g.name AS group_name,
         g.default_region AS group_default_region,
         gl.id AS group_leader_id,
         gl.display_name AS group_leader_name,
         gl.username AS group_leader_username
  FROM conversations c
  LEFT JOIN users u ON u.id = c.assignee_id
  LEFT JOIN channel_accounts a ON a.id = c.account_id
  LEFT JOIN users ao ON ao.id = a.owner_id
  LEFT JOIN groups g ON g.id = c.group_id
  LEFT JOIN users gl ON gl.id = g.leader_id
`;

function escapeLike(value) {
  return String(value || "").replace(/[\\%_]/g, ch => "\\" + ch);
}

// 客户发来消息才记这一笔；客服自己的回复不动它，列表顺序因此不会被顶上去
function markInboundActivity(db, conversationId, at) {
  if (!db || !conversationId) return;
  db.prepare("UPDATE conversations SET last_inbound_at = ? WHERE id = ?").run(at || nowIso(), conversationId);
}

function getConversationById(db, id) {
  return db.prepare(`${CONVERSATION_SELECT} WHERE c.id = ?`).get(id);
}

// 出站消息先落一条占位行（客服一点发送就能看到"已发送"），
// 渠道回执回来后再把远程 id / 翻译后的正文补上
function applyPendingOutbound(db, messageId, patch = {}) {
  const now = patch.now || nowIso();
  db.prepare(
    `UPDATE messages
     SET telegram_message_id = ?, body = ?, meta_json = ?, language = ?,
         delivery_status = 'sent', delivery_updated_at = ?, created_at = COALESCE(?, created_at)
     WHERE id = ?`
  ).run(
    patch.telegramMessageId ? String(patch.telegramMessageId) : null,
    patch.body,
    JSON.stringify(patch.meta || {}),
    patch.language || null,
    now,
    patch.createdAt || null,
    messageId
  );
}

function getConversationByChatId(db, chatId) {
  return db.prepare(`${CONVERSATION_SELECT} WHERE c.telegram_chat_id = ?`).get(String(chatId));
}

function applyModeFilter(where, params, options) {
  const mode = options.mode === "personal" ? "personal" : "shared";
  if (mode === "personal") {
    where.push("c.account_id IS NOT NULL");
  }
  if (options.groupId) {
    where.push("c.group_id = ?");
    params.push(Number(options.groupId));
  } else if (options.ungrouped) {
    where.push("c.group_id IS NULL");
  }
}

function listConversations(db, options) {
  const scope = ["mine", "unassigned", "all"].includes(options.scope) ? options.scope : "all";
  const status = ["open", "pending", "closed", "all"].includes(options.status) ? options.status : "open";
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const offset = Math.max(Number(options.offset) || 0, 0);
  const where = [];
  const params = [];

  applyModeFilter(where, params, options);

  if (options.onlyDuplicates) {
    const ids = duplicateConversationIds(db, options.groupId);
    if (!ids.length) {
      where.push("0");
    } else {
      where.push("c.id IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(ids));
    }
  }

  if (options.isAdmin === false) {
    where.push("c.assignee_id = ?");
    params.push(options.userId);
  }

  if (scope === "mine") {
    where.push("c.assignee_id = ?");
    params.push(options.userId);
  } else if (scope === "unassigned") {
    where.push("c.assignee_id IS NULL");
  }

  if (status !== "all") {
    where.push("c.status = ?");
    params.push(status);
  }

  const query = String(options.q || "").trim();
  if (query) {
    const pattern = "%" + escapeLike(query) + "%";
    where.push(`(c.title LIKE ? ESCAPE '\\' OR c.username LIKE ? ESCAPE '\\'
      OR c.last_message_preview LIKE ? ESCAPE '\\'
      OR c.tags_json LIKE ? ESCAPE '\\' OR c.notes LIKE ? ESCAPE '\\')`);
    params.push(pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = where.length ? " WHERE " + where.join(" AND ") : "";
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS c FROM conversations c${whereSql}`).get(...params).c
  );
  const rows = db.prepare(
    `${CONVERSATION_SELECT}${whereSql}
     ORDER BY (c.unread_count > 0) DESC, COALESCE(c.last_inbound_at, c.last_message_at, c.created_at) DESC, c.id DESC
     LIMIT ? OFFSET ?`
  ).all(...params, limit, offset);

  return {
    items: rows.map(toConversationSummary),
    total,
    limit,
    offset
  };
}

function getConversationCounts(db, options = {}) {
  const where = [];
  const params = [];
  applyModeFilter(where, params, options);
  if (options.isAdmin === false) {
    where.push("assignee_id = ?");
    params.push(options.userId);
  }
  const whereSql = where.length ? " WHERE " + where.join(" AND ") : "";
  const slaMinutes = Number(options.slaMinutes) > 0 ? Number(options.slaMinutes) : 0;
  const overdueCutoff = slaMinutes
    ? new Date(Date.now() - slaMinutes * 60000).toISOString()
    : null;
  const row = db.prepare(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN assignee_id IS NULL THEN 1 ELSE 0 END) AS unassigned,
            SUM(CASE WHEN assignee_id IS NULL AND status = 'open' THEN 1 ELSE 0 END) AS unassigned_open,
            SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
            SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed,
            SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END) AS unread,
            SUM(CASE WHEN status = 'open' AND last_message_direction = 'in' THEN 1 ELSE 0 END) AS unanswered,
            SUM(CASE WHEN ? IS NOT NULL AND status = 'open' AND first_response_at IS NULL
                       AND assigned_at IS NOT NULL AND assigned_at < ? THEN 1 ELSE 0 END) AS overdue,
            SUM(CASE WHEN status != 'closed' AND follow_up_at IS NOT NULL AND follow_up_at <= ?
                     THEN 1 ELSE 0 END) AS followUpDue
     FROM conversations c${whereSql}`
  ).get(overdueCutoff, overdueCutoff, new Date().toISOString(), ...params);

  return {
    all: Number(row.total || 0),
    unassigned: Number(row.unassigned || 0),
    // 一键派单只派 open 的，计数得和后端同一个口径，不然按钮上的数字和实际派出去的对不上
    unassignedOpen: Number(row.unassigned_open || 0),
    open: Number(row.open || 0),
    pending: Number(row.pending || 0),
    closed: Number(row.closed || 0),
    unread: Number(row.unread || 0),
    unanswered: Number(row.unanswered || 0),
    overdue: Number(row.overdue || 0),
    followUpDue: Number(row.followUpDue || 0)
  };
}

function listMessages(db, conversationId, options = {}) {
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const before = String(options.before || "").slice(0, 40);
  const params = [conversationId];
  let where = "WHERE conversation_id = ?";

  if (before) {
    where += " AND created_at < ?";
    params.push(before);
  }

  const rows = db.prepare(
    `SELECT * FROM messages
     ${where} AND deleted_at IS NULL
     ORDER BY created_at DESC, id DESC
     LIMIT ?`
  ).all(...params, limit + 1);

  const hasMore = rows.length > limit;
  const list = rows.slice(0, limit).reverse().map(toPublicMessage);
  return { messages: list, hasMore };
}

function getMessageById(db, id) {
  return db.prepare("SELECT * FROM messages WHERE id = ?").get(id);
}

function refreshConversationPreview(db, conversationId) {
  const last = db.prepare(
    `SELECT body, direction, created_at FROM messages
     WHERE conversation_id = ? AND deleted_at IS NULL
     ORDER BY created_at DESC, id DESC LIMIT 1`
  ).get(conversationId);
  if (!last) {
    db.prepare(
      `UPDATE conversations
       SET last_message_at = NULL, last_message_preview = '', last_message_direction = NULL
       WHERE id = ?`
    ).run(conversationId);
    return;
  }
  db.prepare(
    `UPDATE conversations
     SET last_message_at = ?, last_message_preview = ?, last_message_direction = ?
     WHERE id = ?`
  ).run(last.created_at, messagePreview(last.body), last.direction, conversationId);
}

function softDeleteMessage(db, messageId, options = {}) {
  const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
  if (!row) return null;
  if (row.deleted_at) return row;
  db.prepare(
    `UPDATE messages
     SET deleted_at = ?, deleted_by = ?, deletion_scope = ?, deletion_reason = ?
     WHERE id = ?`
  ).run(
    nowIso(),
    options.deletedBy || null,
    options.scope || "local",
    options.reason || null,
    messageId
  );
  refreshConversationPreview(db, row.conversation_id);
  return db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
}

function roundMinutes(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 10) / 10 : null;
}

// 手动重置当日统计后，"今天"这段从重置时刻重新计数；历史区间保持原样。
// 未重置时 resetIso 为空，退化成原来的 created_at >= startIso。
function rangeWindow(column, startIso, resetIso, todayStartIso) {
  if (!resetIso) return { sql: `${column} >= ?`, params: [startIso] };
  return {
    sql: `((${column} >= ? AND ${column} < ?) OR ${column} >= ?)`,
    params: [startIso, todayStartIso, resetIso]
  };
}

function getStats(db, days = 7, options = {}) {
  const rangeDays = Math.min(Math.max(Number.parseInt(days, 10) || 7, 1), 30);
  const dayStartHour = options.dayStartHour;
  const now = new Date();
  const startDate = rangeStart(rangeDays, now, dayStartHour);
  const startIso = startDate.toISOString();
  const resetIso = options.resetAt ? String(options.resetAt) : null;
  const todayStartIso = rangeStart(1, now, dayStartHour).toISOString();
  const msgWindow = rangeWindow("m.created_at", startIso, resetIso, todayStartIso);
  const convWindow = rangeWindow("created_at", startIso, resetIso, todayStartIso);
  const assignedWindow = rangeWindow("assigned_at", startIso, resetIso, todayStartIso);
  const scopeUserId = options.userId ? Number(options.userId) : null;
  const scopeGroupId = options.groupId ? Number(options.groupId) : null;
  const scopeUngrouped = !scopeUserId && !scopeGroupId && Boolean(options.ungrouped);
  const counts = getConversationCounts(db, {
    isAdmin: !scopeUserId,
    userId: scopeUserId || undefined,
    groupId: scopeGroupId || undefined,
    ungrouped: scopeUngrouped || undefined
  });
  const scopeParams = scopeUserId ? [scopeUserId] : scopeGroupId ? [scopeGroupId] : [];
  const groupScope = scopeGroupId ? " AND group_id = ?" : scopeUngrouped ? " AND group_id IS NULL" : "";
  const convScope = scopeUserId ? " AND assignee_id = ?" : groupScope;
  const convWhere = convScope ? " WHERE" + convScope.replace(/^ AND /, " ") : "";
  const msgScope = scopeUserId ? " AND c.assignee_id = ?" : scopeUngrouped ? " AND c.group_id IS NULL" : scopeGroupId ? " AND c.group_id = ?" : "";
  const agentScope = scopeUserId ? " AND u.id = ?" : scopeGroupId ? " AND u.group_id = ?" : scopeUngrouped ? " AND u.group_id IS NULL" : "";
  const senderScope = scopeUserId ? " AND sender_id = ?" : scopeGroupId ? " AND sender_id IN (SELECT id FROM users WHERE group_id = ?)" : scopeUngrouped ? " AND sender_id IN (SELECT id FROM users WHERE group_id IS NULL)" : "";

  const messageTotals = db.prepare(
    `SELECT SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END) AS inbound,
            SUM(CASE WHEN m.direction = 'out' THEN 1 ELSE 0 END) AS outbound
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id
     WHERE ${msgWindow.sql} AND m.deleted_at IS NULL${msgScope}`
  ).get(...msgWindow.params, ...scopeParams);

  const newConversations = Number(
    db.prepare(
      `SELECT COUNT(*) AS c FROM conversations
       WHERE ${convWindow.sql}${convScope}`
    ).get(...convWindow.params, ...scopeParams).c
  );
  const assignedTotals = db.prepare(
    `SELECT COUNT(*) AS assigned FROM conversations
     WHERE assignee_id IS NOT NULL${convScope}`
  ).get(...scopeParams);
  const totalUnread = Number(
    db.prepare(
      `SELECT COALESCE(SUM(unread_count), 0) AS unread FROM conversations
       ${convWhere}`
    ).get(...scopeParams).unread || 0
  );
  const unanswered = Number(
    db.prepare(
      `SELECT COUNT(*) AS c FROM conversations
       WHERE status != 'closed' AND last_message_direction = 'in'${convScope}`
    ).get(...scopeParams).c || 0
  );
  const newAssigned = Number(
    db.prepare(
      `SELECT COUNT(*) AS c FROM conversations
       WHERE assignee_id IS NOT NULL AND ${assignedWindow.sql}${convScope}`
    ).get(...assignedWindow.params, ...scopeParams).c
  );

  const dailyRows = db.prepare(
    `SELECT ${sqlDay("m.created_at", dayStartHour)} AS day,
            SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END) AS inbound,
            SUM(CASE WHEN m.direction = 'out' THEN 1 ELSE 0 END) AS outbound
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id
     WHERE ${msgWindow.sql} AND m.deleted_at IS NULL${msgScope}
     GROUP BY day`
  ).all(...msgWindow.params, ...scopeParams);
  const newRows = db.prepare(
    `SELECT ${sqlDay("created_at", dayStartHour)} AS day, COUNT(*) AS c
     FROM conversations
     WHERE ${convWindow.sql}${convScope}
     GROUP BY day`
  ).all(...convWindow.params, ...scopeParams);
  const dailyMap = new Map();
  for (const row of dailyRows) {
    dailyMap.set(row.day, {
      inbound: Number(row.inbound || 0),
      outbound: Number(row.outbound || 0),
      newConversations: 0
    });
  }
  for (const row of newRows) {
    const item = dailyMap.get(row.day) || { inbound: 0, outbound: 0, newConversations: 0 };
    item.newConversations = Number(row.c || 0);
    dailyMap.set(row.day, item);
  }

  const daily = [];
  for (let index = 0; index < rangeDays; index++) {
    const key = dayKey(new Date(startDate.getTime() + index * 86400000), dayStartHour);
    const item = dailyMap.get(key) || { inbound: 0, outbound: 0, newConversations: 0 };
    daily.push({ date: key, ...item });
  }

  const outboundByAgent = new Map(
    db.prepare(
      `SELECT sender_id, COUNT(*) AS c
       FROM messages
       WHERE direction = 'out' AND sender_id IS NOT NULL AND ${convWindow.sql}
         AND deleted_at IS NULL${senderScope}
       GROUP BY sender_id`
    ).all(...convWindow.params, ...scopeParams).map(row => [row.sender_id, Number(row.c || 0)])
  );

  const slaTargetMinutes = Math.max(Number(options.slaFirstResponseMinutes) || 15, 1);
  const responseRows = db.prepare(
    `SELECT assignee_id,
            AVG(CASE WHEN first_response_at IS NOT NULL
                     THEN (julianday(first_response_at) - julianday(created_at)) * 1440 END) AS avg_first,
            AVG(CASE WHEN resolved_at IS NOT NULL
                     THEN (julianday(resolved_at) - julianday(created_at)) * 1440 END) AS avg_resolution,
            SUM(CASE WHEN
                  (first_response_at IS NOT NULL
                   AND (julianday(first_response_at) - julianday(created_at)) * 1440 > ?)
                  OR (first_response_at IS NULL AND status != 'closed'
                      AND (julianday('now') - julianday(created_at)) * 1440 > ?)
                THEN 1 ELSE 0 END) AS sla_breaches,
            COUNT(*) AS assigned_in_range
     FROM conversations
     WHERE assignee_id IS NOT NULL AND ${convWindow.sql}${convScope}
     GROUP BY assignee_id`
  ).all(slaTargetMinutes, slaTargetMinutes, ...convWindow.params, ...scopeParams);
  const responseByAgent = new Map(responseRows.map(row => [row.assignee_id, row]));
  const responseTotals = db.prepare(
    `SELECT AVG(CASE WHEN first_response_at IS NOT NULL
                     THEN (julianday(first_response_at) - julianday(created_at)) * 1440 END) AS avg_first,
            AVG(CASE WHEN resolved_at IS NOT NULL
                     THEN (julianday(resolved_at) - julianday(created_at)) * 1440 END) AS avg_resolution,
            SUM(CASE WHEN
                  (first_response_at IS NOT NULL
                   AND (julianday(first_response_at) - julianday(created_at)) * 1440 > ?)
                  OR (first_response_at IS NULL AND status != 'closed'
                      AND (julianday('now') - julianday(created_at)) * 1440 > ?)
                THEN 1 ELSE 0 END) AS sla_breaches,
            COUNT(*) AS assigned_in_range
     FROM conversations
     WHERE assignee_id IS NOT NULL AND ${convWindow.sql}${convScope}`
  ).get(slaTargetMinutes, slaTargetMinutes, ...convWindow.params, ...scopeParams);

  const agents = db.prepare(
    `SELECT u.id, u.username, u.display_name, u.role,
            COUNT(c.id) AS assigned,
            SUM(CASE WHEN c.status = 'open' THEN 1 ELSE 0 END) AS open,
            SUM(CASE WHEN c.status = 'pending' THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN c.status = 'closed' THEN 1 ELSE 0 END) AS closed,
            (SELECT COUNT(*) FROM conversations n
             WHERE n.assignee_id = u.id AND ${convWindow.sql}) AS new_conversations,
            (SELECT COUNT(*) FROM conversations a
             WHERE a.assignee_id = u.id AND ${assignedWindow.sql}) AS new_assigned,
            (SELECT COALESCE(SUM(r.unread_count), 0) FROM conversations r
             WHERE r.assignee_id = u.id) AS unread,
            (SELECT COUNT(*) FROM conversations w
             WHERE w.assignee_id = u.id AND w.status != 'closed'
               AND w.last_message_direction = 'in') AS unanswered
     FROM users u
     LEFT JOIN conversations c ON c.assignee_id = u.id
     WHERE u.active = 1 AND u.role IN ('admin', 'super_admin', 'agent')${agentScope}
     GROUP BY u.id
     ORDER BY assigned DESC, u.display_name ASC`
  ).all(...convWindow.params, ...assignedWindow.params, ...scopeParams).map(row => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    newConversations: Number(row.new_conversations || 0),
    newAssigned: Number(row.new_assigned || 0),
    assigned: Number(row.assigned || 0),
    open: Number(row.open || 0),
    pending: Number(row.pending || 0),
    closed: Number(row.closed || 0),
    unread: Number(row.unread || 0),
    unanswered: Number(row.unanswered || 0),
    outbound: outboundByAgent.get(row.id) || 0,
    avgFirstResponseMinutes: roundMinutes(responseByAgent.get(row.id)?.avg_first),
    avgResolutionMinutes: roundMinutes(responseByAgent.get(row.id)?.avg_resolution),
    slaBreaches: Number(responseByAgent.get(row.id)?.sla_breaches || 0),
    assignedInRange: Number(responseByAgent.get(row.id)?.assigned_in_range || 0),
    slaComplianceRate: Number(responseByAgent.get(row.id)?.assigned_in_range || 0)
      ? Math.round((1 - Number(responseByAgent.get(row.id)?.sla_breaches || 0)
        / Number(responseByAgent.get(row.id)?.assigned_in_range || 1)) * 1000) / 10
      : 100
  }));

  return {
    rangeDays,
    start: startIso,
    end: now.toISOString(),
    totals: {
      conversations: counts.all,
      open: counts.open,
      pending: counts.pending,
      closed: counts.closed,
      unassigned: counts.unassigned,
      assigned: Number(assignedTotals.assigned || 0),
      unread: totalUnread,
      messagesIn: Number(messageTotals.inbound || 0),
      messagesOut: Number(messageTotals.outbound || 0),
      newConversations,
      newAssigned,
      activeAgents: agents.length,
      avgFirstResponseMinutes: roundMinutes(responseTotals?.avg_first),
      avgResolutionMinutes: roundMinutes(responseTotals?.avg_resolution),
      slaBreaches: Number(responseTotals?.sla_breaches || 0),
      slaComplianceRate: Number(responseTotals?.assigned_in_range || 0)
        ? Math.round((1 - Number(responseTotals?.sla_breaches || 0)
          / Number(responseTotals?.assigned_in_range || 1)) * 1000) / 10
        : 100,
      unanswered,
      slaTargetMinutes
    },
    daily,
    agents
  };
}

function getLeadStats(db, days = 1, options = {}) {
  const rangeDays = Math.min(Math.max(Number.parseInt(days, 10) || 1, 1), 90);
  const now = new Date();
  const startIso = rangeStart(rangeDays, now, options.dayStartHour).toISOString();
  const leadWindow = rangeWindow(
    "l.created_at",
    startIso,
    options.resetAt ? String(options.resetAt) : null,
    rangeStart(1, now, options.dayStartHour).toISOString()
  );
  const scopeUserId = options.userId ? Number(options.userId) : null;
  const scopeGroupId = options.groupId ? Number(options.groupId) : null;
  const scope = scopeUserId
    ? " AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = l.conversation_id AND c.assignee_id = ?)"
    : scopeGroupId
      ? " AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = l.conversation_id AND c.group_id = ?)"
      : "";
  const scopeValue = scopeUserId || scopeGroupId;
  const params = scopeValue ? [...leadWindow.params, scopeValue] : leadWindow.params;
  const rows = db.prepare(
    `SELECT l.status AS status, COUNT(*) AS c FROM leads l
      WHERE ${leadWindow.sql}${scope}
      GROUP BY l.status`
  ).all(...params);
  let total = 0;
  let duplicate = 0;
  for (const row of rows) {
    total += Number(row.c);
    if (row.status === "duplicate") duplicate += Number(row.c);
  }
  return { days: rangeDays, total, duplicate, valid: total - duplicate };
}

function leadScopeClause(options = {}) {
  const scopeUserId = options.userId ? Number(options.userId) : null;
  const scopeGroupId = options.groupId ? Number(options.groupId) : null;
  if (scopeUserId) {
    return {
      sql: " AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = l.conversation_id AND c.assignee_id = ?)",
      params: [scopeUserId]
    };
  }
  if (scopeGroupId) {
    return {
      sql: " AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = l.conversation_id AND c.group_id = ?)",
      params: [scopeGroupId]
    };
  }
  return { sql: "", params: [] };
}

// 累计线索（不受统计区间限制），用于大屏的「总共线索 / 重复 / 有效」。
function getLeadTotals(db, options = {}) {
  const scope = leadScopeClause(options);
  const rows = db.prepare(
    `SELECT l.status AS status, COUNT(*) AS c FROM leads l WHERE 1 = 1${scope.sql} GROUP BY l.status`
  ).all(...scope.params);
  let total = 0;
  let duplicate = 0;
  let invalid = 0;
  for (const row of rows) {
    total += Number(row.c);
    if (row.status === "duplicate") duplicate += Number(row.c);
    if (row.status === "invalid") invalid += Number(row.c);
  }
  return { total, duplicate, valid: total - duplicate - invalid };
}

// 每个渠道账号的线索数（今日 / 累计），大屏底部实时列表用。
function getLeadStatsByAccount(db, options = {}) {
  const scope = leadScopeClause(options);
  const todayStart = rangeStart(1, new Date(), options.dayStartHour).toISOString();
  const todayFrom = options.resetAt ? String(options.resetAt) : todayStart;
  const rows = db.prepare(
    `SELECT l.account_id AS account_id,
            COUNT(*) AS total,
            SUM(CASE WHEN l.created_at >= ? THEN 1 ELSE 0 END) AS today_total,
            SUM(CASE WHEN l.status = 'duplicate' THEN 1 ELSE 0 END) AS duplicate,
            SUM(CASE WHEN l.created_at >= ? AND l.status = 'duplicate' THEN 1 ELSE 0 END) AS today_duplicate
       FROM leads l
      WHERE l.account_id IS NOT NULL${scope.sql}
      GROUP BY l.account_id`
  ).all(todayFrom, todayFrom, ...scope.params);
  const map = new Map();
  for (const row of rows) {
    map.set(Number(row.account_id), {
      total: Number(row.total || 0),
      todayTotal: Number(row.today_total || 0),
      duplicate: Number(row.duplicate || 0),
      todayDuplicate: Number(row.today_duplicate || 0)
    });
  }
  return map;
}

function getTeamDailyStats(db, days = 7, options = {}) {
  const rangeDays = Math.min(Math.max(Number.parseInt(days, 10) || 7, 1), 30);
  const scopeUserId = options.userId ? Number(options.userId) : null;
  const scopeGroupId = options.groupId ? Number(options.groupId) : null;
  const scopeParams = scopeUserId ? [scopeUserId] : scopeGroupId ? [scopeGroupId] : [];
  const userScope = scopeUserId ? " AND id = ?" : scopeGroupId ? " AND group_id = ?" : "";
  const convScope = scopeUserId ? " AND c.assignee_id = ?" : scopeGroupId ? " AND c.group_id = ?" : "";
  const dayStartHour = options.dayStartHour;
  const now = new Date();
  const startDate = rangeStart(rangeDays, now, dayStartHour);
  const startIso = startDate.toISOString();
  const resetIso = options.resetAt ? String(options.resetAt) : null;
  const todayStartIso = rangeStart(1, now, dayStartHour).toISOString();
  const convWindow = rangeWindow("c.created_at", startIso, resetIso, todayStartIso);
  const msgWindow = rangeWindow("m.created_at", startIso, resetIso, todayStartIso);

  const users = db.prepare(
    `SELECT id, username, display_name, role
     FROM users
     WHERE active = 1 AND role IN ('admin', 'super_admin', 'agent')${userScope}
     ORDER BY display_name ASC, id ASC`
  ).all(...scopeParams).map(row => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role
  }));

  const contactKey = row => {
    const username = String(row.username || "").trim().toLowerCase();
    if (username) return "username:" + username;
    const title = String(row.title || "").trim().toLowerCase();
    return title ? "title:" + title : "conversation:" + row.conversation_id;
  };

  const createdRows = db.prepare(
    `SELECT c.id AS conversation_id, c.assignee_id, c.username, c.title,
            c.channel, c.account_id, ${sqlDay("c.created_at", dayStartHour)} AS day
     FROM conversations c
     WHERE ${convWindow.sql} AND c.assignee_id IS NOT NULL${convScope}`
  ).all(...convWindow.params, ...scopeParams);

  const effectiveRows = db.prepare(
    `SELECT c.id AS conversation_id, c.assignee_id, c.username, c.title,
            c.channel, c.account_id, ${sqlDay("m.created_at", dayStartHour)} AS day,
            COUNT(*) AS message_count,
            SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END) AS inbound_count,
            SUM(CASE WHEN m.direction = 'out' THEN 1 ELSE 0 END) AS outbound_count
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id
     WHERE ${msgWindow.sql} AND c.assignee_id IS NOT NULL AND m.deleted_at IS NULL${convScope}
     GROUP BY c.id, ${sqlDay("m.created_at", dayStartHour)}
     HAVING SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END) >= 1`
  ).all(...msgWindow.params, ...scopeParams);

  const messageRows = db.prepare(
    `SELECT c.assignee_id, ${sqlDay("m.created_at", dayStartHour)} AS day,
            SUM(CASE WHEN m.direction = 'in' THEN 1 ELSE 0 END) AS inbound,
            SUM(CASE WHEN m.direction = 'out' THEN 1 ELSE 0 END) AS outbound
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id
     WHERE ${msgWindow.sql} AND c.assignee_id IS NOT NULL AND m.deleted_at IS NULL${convScope}
     GROUP BY c.assignee_id, ${sqlDay("m.created_at", dayStartHour)}`
  ).all(...msgWindow.params, ...scopeParams);

  const daysList = [];
  for (let index = 0; index < rangeDays; index += 1) {
    daysList.push(dayKey(new Date(startDate.getTime() + index * 86400000), dayStartHour));
  }

  const perDay = new Map();
  const perUser = new Map();
  const dayNewKeys = new Map();
  const dayEffectiveKeys = new Map();
  const dayContacts = new Map();
  const contactsByKey = new Map();

  const emptyStats = () => ({
    newContacts: new Set(),
    effectiveContacts: new Set(),
    duplicateContacts: new Set(),
    inbound: 0,
    outbound: 0
  });
  const ensureUser = userId => {
    if (!perUser.has(userId)) perUser.set(userId, emptyStats());
    return perUser.get(userId);
  };
  const ensureDay = day => {
    if (!perDay.has(day)) perDay.set(day, new Map());
    return perDay.get(day);
  };
  const ensureDayUser = (day, userId) => {
    const map = ensureDay(day);
    if (!map.has(userId)) map.set(userId, emptyStats());
    return map.get(userId);
  };
  const ensureDaySet = (map, day) => {
    if (!map.has(day)) map.set(day, new Set());
    return map.get(day);
  };
  const ensureContact = row => {
    const key = contactKey(row);
    if (!contactsByKey.has(key)) {
      contactsByKey.set(key, {
        key,
        label: String(row.username ? "@" + row.username : row.title || "未知联系人"),
        employees: new Map(),
        employeeDays: new Map(),
        days: new Set(),
        conversationIds: new Set()
      });
    }
    const contact = contactsByKey.get(key);
    contact.employees.set(row.assignee_id, true);
    if (!contact.employeeDays.has(row.assignee_id)) contact.employeeDays.set(row.assignee_id, new Set());
    contact.employeeDays.get(row.assignee_id).add(row.day);
    contact.days.add(row.day);
    contact.conversationIds.add(row.conversation_id);
    return contact;
  };
  const addDayContact = (day, key, userId) => {
    if (!dayContacts.has(day)) dayContacts.set(day, new Map());
    const map = dayContacts.get(day);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(userId);
  };

  for (const user of users) ensureUser(user.id);

  for (const row of createdRows) {
    const key = contactKey(row);
    const userStats = ensureUser(row.assignee_id);
    const dayStats = ensureDayUser(row.day, row.assignee_id);
    userStats.newContacts.add(key);
    dayStats.newContacts.add(key);
    ensureDaySet(dayNewKeys, row.day).add(key);
    ensureContact(row);
    addDayContact(row.day, key, row.assignee_id);
  }

  for (const row of effectiveRows) {
    const key = contactKey(row);
    const userStats = ensureUser(row.assignee_id);
    const dayStats = ensureDayUser(row.day, row.assignee_id);
    userStats.effectiveContacts.add(key);
    dayStats.effectiveContacts.add(key);
    ensureDaySet(dayEffectiveKeys, row.day).add(key);
    ensureContact(row);
    addDayContact(row.day, key, row.assignee_id);
  }

  for (const row of messageRows) {
    const userStats = ensureUser(row.assignee_id);
    const dayStats = ensureDayUser(row.day, row.assignee_id);
    userStats.inbound += Number(row.inbound || 0);
    userStats.outbound += Number(row.outbound || 0);
    dayStats.inbound += Number(row.inbound || 0);
    dayStats.outbound += Number(row.outbound || 0);
  }

  const duplicateKeysByUser = new Map();
  for (const [day, map] of dayContacts) {
    for (const [key, userIds] of map) {
      if (userIds.size < 2) continue;
      for (const userId of userIds) {
        ensureDayUser(day, userId).duplicateContacts.add(key);
        if (!duplicateKeysByUser.has(userId)) duplicateKeysByUser.set(userId, new Set());
        duplicateKeysByUser.get(userId).add(key);
      }
    }
  }
  for (const [userId, keys] of duplicateKeysByUser) {
    ensureUser(userId).duplicateContacts = new Set(keys);
  }

  const duplicates = [...contactsByKey.values()]
    .filter(contact => contact.employees.size > 1)
    .map(contact => {
      const duplicateDays = [...contact.days]
        .filter(day => (dayContacts.get(day)?.get(contact.key)?.size || 0) > 1)
        .sort();
      return {
        key: contact.key,
        contact: contact.label,
        employeeIds: [...contact.employees.keys()],
        employeeNames: users.filter(user => contact.employees.has(user.id)).map(user => user.displayName),
        days: [...contact.days].sort(),
        duplicateDays,
        conversations: contact.conversationIds.size,
        sameDay: duplicateDays.length > 0
      };
    })
    .sort((left, right) =>
      right.employeeIds.length - left.employeeIds.length
      || right.duplicateDays.length - left.duplicateDays.length
      || right.conversations - left.conversations
    );

  const daily = daysList.map(day => {
    const map = ensureDay(day);
    const dayMap = dayContacts.get(day) || new Map();
    let duplicateContacts = 0;
    for (const userIds of dayMap.values()) {
      if (userIds.size > 1) duplicateContacts += 1;
    }
    return {
      date: day,
      team: {
        newContacts: (dayNewKeys.get(day) || new Set()).size,
        effectiveContacts: (dayEffectiveKeys.get(day) || new Set()).size,
        duplicateContacts
      },
      employees: users.map(user => {
        const stats = map.get(user.id);
        return {
          id: user.id,
          displayName: user.displayName,
          username: user.username,
          newContacts: stats ? stats.newContacts.size : 0,
          effectiveContacts: stats ? stats.effectiveContacts.size : 0,
          duplicateContacts: stats ? stats.duplicateContacts.size : 0,
          inbound: stats ? stats.inbound : 0,
          outbound: stats ? stats.outbound : 0
        };
      })
    };
  });

  const totals = users.map(user => {
    const stats = ensureUser(user.id);
    const newContacts = stats.newContacts.size;
    const effectiveContacts = stats.effectiveContacts.size;
    return {
      id: user.id,
      displayName: user.displayName,
      username: user.username,
      newContacts,
      effectiveContacts,
      duplicateContacts: stats.duplicateContacts.size,
      inbound: stats.inbound,
      outbound: stats.outbound,
      effectiveRate: (() => {
        const contactCount = new Set([...stats.newContacts, ...stats.effectiveContacts]).size;
        return contactCount ? Math.round((effectiveContacts / contactCount) * 1000) / 10 : 0;
      })()
    };
  });

  const allNewKeys = new Set(createdRows.map(contactKey));
  const allEffectiveKeys = new Set(effectiveRows.map(contactKey));
  const allContactKeys = new Set([...allNewKeys, ...allEffectiveKeys]);
  const duplicateKeys = new Set(duplicates.map(item => item.key));
  const activeEmployees = totals.filter(item =>
    item.newContacts > 0 || item.effectiveContacts > 0 || item.inbound > 0 || item.outbound > 0
  ).length;
  const team = {
    totalNewContacts: allNewKeys.size,
    totalEffectiveContacts: allEffectiveKeys.size,
    totalContacts: allContactKeys.size,
    duplicateContacts: duplicateKeys.size,
    duplicateRate: allContactKeys.size
      ? Math.round((duplicateKeys.size / allContactKeys.size) * 1000) / 10
      : 0,
    effectiveRate: allContactKeys.size
      ? Math.round((allEffectiveKeys.size / allContactKeys.size) * 1000) / 10
      : 0,
    activeEmployees,
    totalEmployees: users.length,
    zeroContactEmployees: Math.max(0, users.length - activeEmployees),
    avgNewPerEmployee: users.length
      ? Math.round((allNewKeys.size / users.length) * 10) / 10
      : 0,
    avgEffectivePerEmployee: users.length
      ? Math.round((allEffectiveKeys.size / users.length) * 10) / 10
      : 0,
    inbound: totals.reduce((sum, item) => sum + item.inbound, 0),
    outbound: totals.reduce((sum, item) => sum + item.outbound, 0)
  };

  return {
    rangeDays,
    start: startIso,
    end: now.toISOString(),
    users,
    daily,
    totals,
    duplicates,
    team,
    definition: "进人=当天新建会话的不同联系人；有效聊天=当天客户主动发过至少 1 条消息的不同联系人；重复=同一联系人出现在多个员工名下，同日重复会额外标注。"
  };
}

function getLatestAiSuggestion(db, conversationId) {
  return toPublicAiSuggestion(
    db.prepare(
      `SELECT * FROM ai_suggestions
       WHERE conversation_id = ? AND status = 'pending'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`
    ).get(conversationId)
  );
}

function getAiSuggestionById(db, id) {
  return db.prepare("SELECT * FROM ai_suggestions WHERE id = ?").get(id);
}

function updateAiSuggestionStatus(db, id, status) {
  db.prepare(
    "UPDATE ai_suggestions SET status = ?, updated_at = ? WHERE id = ?"
  ).run(status, new Date().toISOString(), id);
}

// 快捷回复是每个人自己的：只返回本人创建的，按自己排好的顺序。
function listCannedReplies(db, userId) {
  const rows = db.prepare(
    `SELECT r.*, u.display_name AS created_by_name,
            a.name AS asset_name, a.mime AS asset_mime
     FROM canned_replies r
     LEFT JOIN users u ON u.id = r.created_by
     LEFT JOIN media_assets a ON a.id = r.asset_id
     WHERE r.created_by = ?
     ORDER BY r.sort_order ASC, r.id ASC`
  ).all(userId);
  return rows.map(toCannedReply);
}

function getCannedReplyById(db, id) {
  return db.prepare(
    `SELECT r.*, u.display_name AS created_by_name,
            a.name AS asset_name, a.mime AS asset_mime
     FROM canned_replies r
     LEFT JOIN users u ON u.id = r.created_by
     LEFT JOIN media_assets a ON a.id = r.asset_id
     WHERE r.id = ?`
  ).get(id);
}

function getConversationMessagesForExport(db, conversationId) {
  return db.prepare(
    "SELECT * FROM messages WHERE conversation_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC"
  ).all(conversationId).map(toPublicMessage);
}

// 批量物理删除会话。两种模式二选一：按 id 列表（勾选），或按 created_at 早于某天（一键清理昨日之前）。
// groupId 非空时限定只看该分组（组长只删本组）；为 null 表示超管删全站。
// 消息表对 conversations 是 ON DELETE CASCADE，删会话即级联清空消息。
// 删掉的会话只删本地记录，WhatsApp / Facebook 那边的聊天还在，
// 重连或重新同步时会把老消息再推一遍，会话就又"复活"了。
// 所以删除时记一条墓碑：比删除时间旧的消息一律不重建，删除之后客户真发了新消息才放行。
// 消息时间戳只到秒，WhatsApp 的时间还带自己的时钟，删完紧接着来的新消息可能看着比删除时间还早，
// 所以留 60 秒缓冲：一分钟内的时间都算"新消息"，不至于把真客户的留言吞掉。
const TOMBSTONE_GRACE_MS = 60 * 1000;

function isChatDeleted(db, channel, chatId, messageAt) {
  if (!db || !channel || !chatId) return false;
  const row = db
    .prepare("SELECT deleted_at FROM conversation_tombstones WHERE channel = ? AND chat_id = ?")
    .get(String(channel), String(chatId));
  if (!row) return false;
  const atMs = Date.parse(String(messageAt || ""));
  const deletedMs = Date.parse(String(row.deleted_at));
  const isNewMessage = Number.isFinite(atMs) && Number.isFinite(deletedMs)
    ? atMs > deletedMs - TOMBSTONE_GRACE_MS
    : false;
  if (isNewMessage) {
    db.prepare("DELETE FROM conversation_tombstones WHERE channel = ? AND chat_id = ?")
      .run(String(channel), String(chatId));
    return false;
  }
  return true;
}

function markChatDeleted(db, { channel, chatId, at, deletedBy = null }) {
  if (!db || !channel || !chatId) return;
  db.prepare(
    `INSERT INTO conversation_tombstones (channel, chat_id, deleted_at, deleted_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (channel, chat_id)
     DO UPDATE SET deleted_at = excluded.deleted_at, deleted_by = excluded.deleted_by`
  ).run(String(channel), String(chatId), at || nowIso(), deletedBy);
}

function deleteConversationsBulk(db, { groupId, ids, beforeDate, all, deletedBy = null } = {}) {
  const conditions = [];
  const params = [];

  if (groupId !== null && groupId !== undefined) {
    conditions.push("c.group_id = ?");
    params.push(Number(groupId));
  }
  if (Array.isArray(ids) && ids.length) {
    const cleanIds = ids.map(Number).filter(Number.isInteger).filter(id => id > 0);
    if (!cleanIds.length) return { deleted: [] };
    conditions.push(`c.id IN (${cleanIds.map(() => "?").join(",")})`);
    params.push(...cleanIds);
  } else if (beforeDate) {
    // created_at 早于当天 0 点的会话都算"这一批之前"
    conditions.push("c.created_at < ?");
    params.push(`${String(beforeDate).slice(0, 10)}T00:00:00`);
  } else if (!all) {
    // all 是超管点「删除全部会话」才传的；没给条件就不动数据
    return { deleted: [] };
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db.prepare(
    `SELECT c.id, c.title, c.channel, c.telegram_chat_id
     FROM conversations c ${where}
     ORDER BY c.id ASC`
  ).all(...params);

  if (!rows.length) return { deleted: [] };

  const idsToDelete = rows.map(row => row.id);
  const placeholders = idsToDelete.map(() => "?").join(",");
  const deletedAt = nowIso();
  db.prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`).run(...idsToDelete);
  for (const row of rows) {
    markChatDeleted(db, {
      channel: row.channel,
      chatId: row.telegram_chat_id,
      at: deletedAt,
      deletedBy
    });
  }

  return { deleted: rows };
}

module.exports = {
  CONVERSATION_SELECT,
  applyPendingOutbound,
  escapeLike,
  getConversationById,
  getConversationByChatId,
  markInboundActivity,
  listConversations,
  getConversationCounts,
  listMessages,
  getMessageById,
  refreshConversationPreview,
  softDeleteMessage,
  getConversationMessagesForExport,
  deleteConversationsBulk,
  isChatDeleted,
  markChatDeleted,
  getLatestAiSuggestion,
  getAiSuggestionById,
  updateAiSuggestionStatus,
  listCannedReplies,
  getCannedReplyById,
  getStats,
  getTeamDailyStats,
  getLeadStats,
  getLeadTotals,
  getLeadStatsByAccount
};
