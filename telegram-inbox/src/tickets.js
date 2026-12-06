const { nowIso, parseTags, messagePreview } = require("./util");
const { audit, withTransaction, getSetting, setSetting } = require("./db");
const { dayKey } = require("./day");

const STATUSES = ["new", "in_progress", "waiting_customer", "resolved", "closed"];
const OPEN_STATUSES = ["new", "in_progress", "waiting_customer"];
const PRIORITIES = ["p0", "p1", "p2", "p3"];
const CATEGORIES = ["general", "consult", "bug", "billing", "complaint", "feature"];

const SLA = {
  p0: { firstResponseMinutes: 15, resolutionMinutes: 120 },
  p1: { firstResponseMinutes: 60, resolutionMinutes: 480 },
  p2: { firstResponseMinutes: 240, resolutionMinutes: 1440 },
  p3: { firstResponseMinutes: 480, resolutionMinutes: 4320 }
};

const TICKET_ASSIGNMENT_KEY = "ticket_assignment_settings";
const TICKET_ASSIGNMENT_STRATEGIES = ["round_robin", "least_open"];

function readTicketAssignmentSettings(db) {
  const defaults = {
    enabled: false,
    strategy: "least_open",
    maxOpen: 0,
    escalateOverdue: false
  };
  const raw = getSetting(db, TICKET_ASSIGNMENT_KEY, null);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed.enabled === undefined ? defaults.enabled : Boolean(parsed.enabled),
      strategy: TICKET_ASSIGNMENT_STRATEGIES.includes(parsed.strategy)
        ? parsed.strategy : defaults.strategy,
      maxOpen: Math.min(Math.max(Number(parsed.maxOpen) || 0, 0), 999),
      escalateOverdue: parsed.escalateOverdue === undefined
        ? defaults.escalateOverdue : Boolean(parsed.escalateOverdue)
    };
  } catch {
    return defaults;
  }
}

function saveTicketAssignmentSettings(db, input = {}) {
  const next = {
    enabled: Boolean(input.enabled),
    strategy: TICKET_ASSIGNMENT_STRATEGIES.includes(input.strategy)
      ? input.strategy : "least_open",
    maxOpen: Math.min(Math.max(Number(input.maxOpen) || 0, 0), 999),
    escalateOverdue: Boolean(input.escalateOverdue)
  };
  setSetting(db, TICKET_ASSIGNMENT_KEY, JSON.stringify(next));
  return next;
}

class TicketError extends Error {
  constructor(message, code = "INVALID_INPUT") {
    super(message);
    this.name = "TicketError";
    this.code = code;
  }
}

const TICKET_SELECT = `
  SELECT t.*,
         u.display_name AS assignee_name,
         u.username AS assignee_username,
         c.title AS conversation_title,
         c.channel AS conversation_channel,
         a.label AS account_label,
         a.display_name AS account_display_name,
         a.channel AS account_channel,
         cb.display_name AS created_by_name,
         g.name AS group_name
  FROM tickets t
  LEFT JOIN users u ON u.id = t.assignee_id
  LEFT JOIN conversations c ON c.id = t.conversation_id
  LEFT JOIN channel_accounts a ON a.id = t.account_id
  LEFT JOIN users cb ON cb.id = t.created_by
  LEFT JOIN groups g ON g.id = t.group_id
`;

function addMinutes(iso, minutes) {
  const date = new Date(iso);
  return new Date(date.getTime() + Number(minutes) * 60 * 1000).toISOString();
}

function nextTicketNo(db, now) {
  const day = String(now).slice(0, 10).replace(/-/g, "");
  const current = db.prepare("SELECT next FROM ticket_sequences WHERE day = ?").get(day);
  const sequence = current ? Number(current.next) : 1;
  db.prepare(
    `INSERT INTO ticket_sequences (day, next) VALUES (?, 2)
     ON CONFLICT(day) DO UPDATE SET next = next + 1`
  ).run(day);
  return `TK-${day}-${String(sequence).padStart(4, "0")}`;
}

function slaFor(priority, createdAt) {
  const spec = SLA[priority] || SLA.p2;
  return {
    firstResponseDueAt: addMinutes(createdAt, spec.firstResponseMinutes),
    resolutionDueAt: addMinutes(createdAt, spec.resolutionMinutes)
  };
}

function isTerminal(status) {
  return status === "resolved" || status === "closed";
}

function toTicket(row) {
  if (!row) return null;
  const now = nowIso();
  const terminal = isTerminal(row.status);
  const firstResponseOverdue = Boolean(
    !row.first_responded_at && !terminal &&
    row.first_response_due_at && row.first_response_due_at < now
  );
  const resolutionOverdue = Boolean(
    !terminal && row.resolution_due_at && row.resolution_due_at < now
  );
  return {
    id: row.id,
    ticketNo: row.ticket_no,
    title: row.title,
    description: row.description || "",
    status: row.status,
    priority: row.priority,
    category: row.category || "general",
    requesterName: row.requester_name || "",
    requesterHandle: row.requester_handle || "",
    groupId: row.group_id === null || row.group_id === undefined ? null : Number(row.group_id),
    groupName: row.group_name || "",
    conversationId: row.conversation_id || null,
    conversationTitle: row.conversation_title || "",
    conversationChannel: row.conversation_channel || "",
    accountId: row.account_id || null,
    accountLabel: row.account_label || row.account_display_name || "",
    accountChannel: row.account_channel || "",
    assigneeId: row.assignee_id || null,
    assigneeName: row.assignee_name || "",
    createdBy: row.created_by || null,
    createdByName: row.created_by_name || "",
    firstResponseDueAt: row.first_response_due_at || null,
    resolutionDueAt: row.resolution_due_at || null,
    firstRespondedAt: row.first_responded_at || null,
    resolvedAt: row.resolved_at || null,
    closedAt: row.closed_at || null,
    escalatedAt: row.escalated_at || null,
    tags: parseTags(row.tags_json),
    overdue: firstResponseOverdue || resolutionOverdue,
    firstResponseOverdue,
    resolutionOverdue,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toEvent(row) {
  if (!row) return null;
  return {
    id: row.id,
    ticketId: row.ticket_id,
    actorId: row.actor_id || null,
    actorName: row.actor_name || "",
    type: row.type,
    fromValue: row.from_value || "",
    toValue: row.to_value || "",
    body: row.body || "",
    visibility: row.visibility || "internal",
    messageId: row.message_id || null,
    createdAt: row.created_at
  };
}

function createTicketsService({ db, config = {}, logger, broadcaster, sendReply }) {
  function emit(event) {
    if (!broadcaster) return;
    try {
      if (typeof broadcaster === "function") broadcaster(event);
      else broadcaster.broadcast?.(event);
    } catch (error) {
      logger?.warn("工单实时推送失败", error.message);
    }
  }

  function ticketRow(id) {
    return db.prepare(`${TICKET_SELECT} WHERE t.id = ?`).get(id);
  }

  // 工单跟会话一样按组隔离：超管看全部，组长看本组，客服看本组里自己的和未分配的。
  // 没有分组的人只看 group_id 为空的平台工单，绝不能把 null 当成「不过滤」。
  function userGroupId(user) {
    return user?.groupId ? Number(user.groupId) : null;
  }

  function groupFilter(user, alias = "t") {
    const groupId = userGroupId(user);
    return groupId === null
      ? { sql: `${alias}.group_id IS NULL`, params: [] }
      : { sql: `${alias}.group_id = ?`, params: [groupId] };
  }

  function sameGroup(user, row) {
    if (user.role === "super_admin") return true;
    const groupId = userGroupId(user);
    if (groupId === null) return row.group_id === null || row.group_id === undefined;
    return Number(row.group_id) === groupId;
  }

  function canView(user, row) {
    if (!user || !row) return false;
    if (user.role === "super_admin") return true;
    if (user.role === "admin") return sameGroup(user, row);
    if (user.role !== "agent") return false;
    if (!sameGroup(user, row)) return false;
    return row.assignee_id === null || row.assignee_id === user.id;
  }

  function canEdit(user, row) {
    return canView(user, row);
  }

  function requireTicket(user, id, options = {}) {
    const row = id ? ticketRow(id) : null;
    if (!row) throw new TicketError("工单不存在", "NOT_FOUND");
    const allowed = options.edit ? canEdit(user, row) : canView(user, row);
    if (!allowed) throw new TicketError("没有权限访问这个工单", "FORBIDDEN");
    return row;
  }

  function validateAssignee(id, groupId = null) {
    if (id === null || id === undefined || id === "") return null;
    const value = Number.parseInt(id, 10);
    if (!Number.isFinite(value) || value <= 0) throw new TicketError("负责人 ID 不合法");
    const user = db.prepare(
      "SELECT id, active, role, group_id FROM users WHERE id = ?"
    ).get(value);
    if (!user || !user.active || !["admin", "super_admin", "agent"].includes(user.role)) {
      throw new TicketError("负责人不存在、已停用或不是客服账号");
    }
    const target = user.group_id === null || user.group_id === undefined ? null : Number(user.group_id);
    const ticketGroup = groupId === null || groupId === undefined ? null : Number(groupId);
    if (target !== ticketGroup) {
      throw new TicketError("只能把工单派给本组的客服", "FORBIDDEN");
    }
    return user.id;
  }

  function normalizePriority(value, fallback = "p2") {
    const priority = String(value || fallback).toLowerCase();
    return PRIORITIES.includes(priority) ? priority : fallback;
  }

  function normalizeCategory(value) {
    const category = String(value || "general").toLowerCase();
    return CATEGORIES.includes(category) ? category : "general";
  }

  function normalizeTags(value) {
    if (!Array.isArray(value)) return [];
    return parseTags(value).slice(0, 8);
  }
  function chooseAutoAssignee(groupId = null) {
    const settings = readTicketAssignmentSettings(db);
    if (!settings.enabled) return null;
    const open = OPEN_STATUSES.map(status => `'${status}'`).join(", ");
    const group = groupId === null || groupId === undefined ? null : Number(groupId);
    const agents = db.prepare(
      `SELECT u.id, u.display_name,
              (SELECT COUNT(*) FROM tickets t
               WHERE t.assignee_id = u.id AND t.status IN (${open})) AS open_count
       FROM users u
       WHERE u.active = 1 AND u.role = 'agent'
         AND ${group === null ? "u.group_id IS NULL" : "u.group_id = ?"}
       ORDER BY u.id ASC`
    ).all(...(group === null ? [] : [group])).map(row => ({
      id: Number(row.id),
      displayName: row.display_name,
      openCount: Number(row.open_count || 0)
    }));
    const eligible = agents.filter(agent => !settings.maxOpen || agent.openCount < settings.maxOpen);
    if (!eligible.length) return null;

    let chosen;
    if (settings.strategy === "round_robin") {
      const cursor = Number(getSetting(db, "ticket_assign_cursor", "0")) || 0;
      chosen = eligible[cursor % eligible.length];
      setSetting(db, "ticket_assign_cursor", String((cursor + 1) % eligible.length));
    } else {
      chosen = eligible.sort((a, b) => a.openCount - b.openCount || a.id - b.id)[0];
    }
    return { id: chosen.id, displayName: chosen.displayName };
  }

  function assignmentSettings() {
    return readTicketAssignmentSettings(db);
  }

  function saveAssignmentSettings(input = {}) {
    return saveTicketAssignmentSettings(db, input);
  }

  function addEvent(ticketId, actorId, type, fromValue, toValue, body, createdAt) {
    db.prepare(
      `INSERT INTO ticket_events
         (ticket_id, actor_id, type, from_value, to_value, body, visibility, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'system', ?)`
    ).run(
      ticketId,
      actorId || null,
      type,
      fromValue === null || fromValue === undefined ? null : String(fromValue),
      toValue === null || toValue === undefined ? null : String(toValue),
      body || null,
      createdAt
    );
  }

  function scopedWhere(user, alias = "t") {
    if (!user) throw new TicketError("没有权限访问工单", "FORBIDDEN");
    if (user.role === "super_admin") return { sql: "1 = 1", params: [] };
    const group = groupFilter(user, alias);
    if (user.role === "admin") {
      return group;
    }
    if (user.role === "agent") {
      return {
        sql: `${group.sql} AND (${alias}.assignee_id = ? OR ${alias}.assignee_id IS NULL)`,
        params: [...group.params, user.id]
      };
    }
    throw new TicketError("没有权限访问工单", "FORBIDDEN");
  }

  function countTickets(user, extraSql = "", extraParams = []) {
    const scope = scopedWhere(user);
    const sql = `SELECT COUNT(*) AS c FROM tickets t WHERE ${scope.sql}${extraSql ? ` AND ${extraSql}` : ""}`;
    return Number(db.prepare(sql).get(...scope.params, ...extraParams).c || 0);
  }

  function countsFor(user) {
    const now = nowIso();
    const open = OPEN_STATUSES.map(status => `'${status}'`).join(", ");
    return {
      all: countTickets(user),
      mine: Number(db.prepare(
        `SELECT COUNT(*) AS c FROM tickets t WHERE t.assignee_id = ? AND ${scopedWhere(user).sql}`
      ).get(user.id, ...scopedWhere(user).params).c || 0),
      unassigned: countTickets(user, "t.assignee_id IS NULL"),
      open: countTickets(user, `t.status IN (${open})`),
      overdue: countTickets(
        user,
        `t.status IN (${open}) AND ((t.first_responded_at IS NULL AND t.first_response_due_at < ?) OR t.resolution_due_at < ?)`,
        [now, now]
      ),
      resolved: countTickets(user, "t.status = 'resolved'")
    };
  }

  function list(user, options = {}) {
    if (!user || !["admin", "super_admin", "agent"].includes(user.role)) {
      throw new TicketError("没有权限访问工单", "FORBIDDEN");
    }
    const view = ["mine", "unassigned", "all", "overdue", "resolved"].includes(options.view)
      ? options.view : "mine";
    const status = STATUSES.includes(options.status) ? options.status : "all";
    const priority = options.priority === "p01"
      ? "p01"
      : PRIORITIES.includes(options.priority) ? options.priority : "all";
    const category = CATEGORIES.includes(options.category) ? options.category : "all";
    const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
    const offset = Math.max(Number(options.offset) || 0, 0);
    const now = nowIso();
    const scope = scopedWhere(user);
    const where = [scope.sql];
    const params = [...scope.params];

    if (view === "mine") {
      where.push("t.assignee_id = ?");
      params.push(user.id);
    } else if (view === "unassigned") {
      where.push("t.assignee_id IS NULL");
    } else if (view === "overdue") {
      where.push("t.status IN ('new', 'in_progress', 'waiting_customer')");
      where.push("((t.first_responded_at IS NULL AND t.first_response_due_at < ?) OR t.resolution_due_at < ?)");
      params.push(now, now);
    } else if (view === "resolved") {
      where.push("t.status = 'resolved'");
    }

    if (status !== "all") {
      where.push("t.status = ?");
      params.push(status);
    }
    if (priority === "p01") {
      where.push("t.priority IN ('p0', 'p1')");
    } else if (priority !== "all") {
      where.push("t.priority = ?");
      params.push(priority);
    }
    if (category !== "all") {
      where.push("t.category = ?");
      params.push(category);
    }

    const q = String(options.q || "").trim().slice(0, 80);
    if (q) {
      const pattern = `%${q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
      where.push(`(t.ticket_no LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\'
        OR t.requester_name LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')`);
      params.push(pattern, pattern, pattern, pattern);
    }

    const whereSql = `WHERE ${where.join(" AND ")}`;
    const total = Number(db.prepare(`SELECT COUNT(*) AS c FROM tickets t ${whereSql}`).get(...params).c || 0);
    const rows = db.prepare(
      `${TICKET_SELECT}
       ${whereSql}
       ORDER BY CASE WHEN t.status IN ('resolved', 'closed') THEN 1 ELSE 0 END,
                CASE t.priority WHEN 'p0' THEN 0 WHEN 'p1' THEN 1 WHEN 'p2' THEN 2 ELSE 3 END,
                COALESCE(t.resolution_due_at, t.created_at) ASC,
                t.updated_at DESC, t.id DESC
       LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);

    return {
      items: rows.map(toTicket),
      total,
      limit,
      offset,
      view,
      filters: { status, priority, category, q },
      counts: countsFor(user)
    };
  }

  function get(user, id) {
    const row = requireTicket(user, id);
    const events = db.prepare(
      `SELECT e.*, u.display_name AS actor_name
       FROM ticket_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.ticket_id = ?
       ORDER BY e.created_at ASC, e.id ASC`
    ).all(row.id).map(toEvent);
    return { ticket: toTicket(row), events };
  }

  function create(user, input = {}) {
    if (!user || !["admin", "super_admin", "agent"].includes(user.role)) {
      throw new TicketError("没有权限创建工单", "FORBIDDEN");
    }
    const now = nowIso();
    let conversation = null;
    if (input.conversationId !== undefined && input.conversationId !== null && input.conversationId !== "") {
      const conversationId = Number.parseInt(input.conversationId, 10);
      conversation = conversationId
        ? db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId)
        : null;
      if (!conversation) throw new TicketError("关联会话不存在", "NOT_FOUND");
      if (!["admin", "super_admin"].includes(user.role) && conversation.assignee_id !== user.id) {
        throw new TicketError("只能从分配给自己的会话创建工单", "FORBIDDEN");
      }
      if (user.role !== "super_admin" && !sameGroup(user, conversation)) {
        throw new TicketError("只能从本组的会话创建工单", "FORBIDDEN");
      }
    }

    // 工单跟着会话的组走；没有会话就跟着创建人走；都没有就是平台级（只有超管看得到）。
    const groupId = conversation
      ? (conversation.group_id === null || conversation.group_id === undefined ? null : Number(conversation.group_id))
      : userGroupId(user);

    let title = String(input.title || "").trim();
    if (!title && conversation) title = `${conversation.title} · 客服工单`;
    if (!title) throw new TicketError("请填写工单标题");
    title = title.slice(0, 160);

    let description = String(input.description || "").trim();
    if (!description && conversation) {
      description = `来自 ${conversation.title || "客户"} 的会话。\n${messagePreview(conversation.last_message_preview || "客户发起工单", 500)}`;
    }
    description = description.slice(0, 5000);

    const priority = normalizePriority(input.priority);
    const category = normalizeCategory(input.category);
    const tags = normalizeTags(input.tags);
    const autoRequested = input.assigneeId === "auto";
    const hasAssigneeInput = Object.prototype.hasOwnProperty.call(input, "assigneeId") && !autoRequested;
    let assigneeId = null;
    if (hasAssigneeInput && input.assigneeId !== null && input.assigneeId !== "") {
      assigneeId = validateAssignee(input.assigneeId, groupId);
      if (!["admin", "super_admin"].includes(user.role) && assigneeId !== user.id) {
        throw new TicketError("客服只能把工单分配给自己", "FORBIDDEN");
      }
    }
    if (!assigneeId && conversation?.assignee_id) assigneeId = conversation.assignee_id;
    if (!assigneeId && user.role === "agent") assigneeId = user.id;

    let autoAssignee = null;
    if (!assigneeId && !hasAssigneeInput) {
      autoAssignee = chooseAutoAssignee(groupId);
      if (autoAssignee) assigneeId = autoAssignee.id;
    }

    const requestedName = String(input.requesterName || "").trim().slice(0, 120);
    const requestedHandle = String(input.requesterHandle || "").trim().slice(0, 120);
    const due = slaFor(priority, now);
    let ticketId;
    withTransaction(db, () => {
      const ticketNo = nextTicketNo(db, now);
      const result = db.prepare(
        `INSERT INTO tickets
           (ticket_no, title, description, status, priority, category,
            requester_name, requester_handle, conversation_id, account_id, assignee_id,
            created_by, group_id, first_response_due_at, resolution_due_at, tags_json, created_at, updated_at)
         VALUES (?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        ticketNo,
        title,
        description,
        priority,
        category,
        conversation ? conversation.title : requestedName,
        conversation ? (conversation.username || "") : requestedHandle,
        conversation ? conversation.id : null,
        conversation ? conversation.account_id : null,
        assigneeId,
        user.id,
        groupId,
        due.firstResponseDueAt,
        due.resolutionDueAt,
        JSON.stringify(tags),
        now,
        now
      );
      ticketId = Number(result.lastInsertRowid);
      db.prepare(
        `INSERT INTO ticket_events (ticket_id, actor_id, type, body, visibility, created_at)
         VALUES (?, ?, 'created', ?, 'system', ?)`
      ).run(ticketId, user.id, "创建工单", now);
      if (autoAssignee) {
        addEvent(
          ticketId,
          null,
          "auto_assigned",
          null,
          autoAssignee.id,
          `自动派单给 ${autoAssignee.displayName}`,
          now
        );
      }
    });

    const row = ticketRow(ticketId);
    const ticket = toTicket(row);
    audit(db, user.id, "ticket.created", "ticket", ticketId, JSON.stringify({
      ticketNo: ticket.ticketNo,
      conversationId: ticket.conversationId,
      assigneeId: ticket.assigneeId
    }));
    emit({ type: "ticket.created", ticket, assigneeId: ticket.assigneeId });
    return ticket;
  }

  function update(user, id, input = {}) {
    const row = requireTicket(user, id, { edit: true });
    const body = input || {};
    const fields = ["title", "description", "status", "priority", "category", "assigneeId", "tags"];
    if (!fields.some(field => Object.prototype.hasOwnProperty.call(body, field))) {
      throw new TicketError("没有需要更新的字段");
    }

    const sets = [];
    const params = [];
    const events = [];
    const now = nowIso();
    let nextStatus = row.status;
    let nextPriority = row.priority;

    if (Object.prototype.hasOwnProperty.call(body, "status")) {
      const status = String(body.status);
      if (!STATUSES.includes(status)) throw new TicketError("工单状态不合法");
      if (status !== row.status) {
        nextStatus = status;
        sets.push("status = ?");
        params.push(status);
        events.push({ type: "status", from: row.status, to: status });
        if (status === "resolved") {
          sets.push("resolved_at = ?", "closed_at = NULL");
          params.push(now);
        } else if (status === "closed") {
          sets.push("closed_at = ?");
          params.push(now);
          if (!row.resolved_at) {
            sets.push("resolved_at = ?");
            params.push(now);
          }
        } else {
          sets.push("resolved_at = NULL", "closed_at = NULL", "escalated_at = NULL");
        }
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "priority")) {
      const priority = String(body.priority).toLowerCase();
      if (!PRIORITIES.includes(priority)) throw new TicketError("优先级不合法");
      if (priority !== row.priority) {
        nextPriority = priority;
        const due = slaFor(priority, row.created_at);
        sets.push("priority = ?", "first_response_due_at = ?", "resolution_due_at = ?");
        params.push(priority, due.firstResponseDueAt, due.resolutionDueAt);
        events.push({ type: "priority", from: row.priority, to: priority });
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "assigneeId")) {
      let assigneeId = null;
      if (body.assigneeId !== null && body.assigneeId !== "") {
        assigneeId = validateAssignee(body.assigneeId, row.group_id);
        if (!["admin", "super_admin"].includes(user.role) && assigneeId !== user.id) {
          throw new TicketError("客服只能把工单分配给自己", "FORBIDDEN");
        }
      }
      if (assigneeId !== row.assignee_id) {
        sets.push("assignee_id = ?");
        params.push(assigneeId);
        events.push({ type: "assignee", from: row.assignee_id, to: assigneeId });
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "title")) {
      const title = String(body.title || "").trim();
      if (!title) throw new TicketError("工单标题不能为空");
      if (title.slice(0, 160) !== row.title) {
        sets.push("title = ?");
        params.push(title.slice(0, 160));
        events.push({ type: "title", from: row.title, to: title.slice(0, 160) });
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "description")) {
      const description = String(body.description || "").trim().slice(0, 5000);
      if (description !== (row.description || "")) {
        sets.push("description = ?");
        params.push(description);
        events.push({ type: "description", from: "", to: "" });
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "category")) {
      const category = normalizeCategory(body.category);
      if (category !== (row.category || "general")) {
        sets.push("category = ?");
        params.push(category);
        events.push({ type: "category", from: row.category, to: category });
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, "tags")) {
      if (!Array.isArray(body.tags)) throw new TicketError("标签必须是数组");
      const tags = normalizeTags(body.tags);
      sets.push("tags_json = ?");
      params.push(JSON.stringify(tags));
      events.push({ type: "tags", from: "", to: JSON.stringify(tags) });
    }

    if (!sets.length) return toTicket(ticketRow(id));
    sets.push("updated_at = ?");
    params.push(now, id);

    withTransaction(db, () => {
      db.prepare(`UPDATE tickets SET ${sets.join(", ")} WHERE id = ?`).run(...params);
      for (const event of events) {
        db.prepare(
          `INSERT INTO ticket_events (ticket_id, actor_id, type, from_value, to_value, visibility, created_at)
           VALUES (?, ?, ?, ?, ?, 'system', ?)`
        ).run(id, user.id, event.type, event.from || null, event.to === null ? null : String(event.to), now);
      }
    });

    const updated = toTicket(ticketRow(id));
    audit(db, user.id, "ticket.updated", "ticket", id, JSON.stringify({ fields: Object.keys(body) }));
    emit({ type: "ticket.updated", ticket: updated, assigneeId: updated.assigneeId, previousAssigneeId: row.assignee_id });
    return updated;
  }

  async function addComment(user, id, input = {}) {
    const row = requireTicket(user, id, { edit: true });
    const body = String(input.body || "").trim();
    if (!body) throw new TicketError("评论不能为空");
    if (body.length > 5000) throw new TicketError("评论不能超过 5000 个字符");
    const visibility = input.visibility === "customer" ? "customer" : "internal";
    let messageId = null;
    let conversation = null;

    if (visibility === "customer") {
      if (!row.conversation_id) throw new TicketError("工单未关联会话，只能写内部备注", "NOT_CONFIGURED");
      conversation = db.prepare("SELECT * FROM conversations WHERE id = ?").get(row.conversation_id);
      if (!conversation) throw new TicketError("关联会话不存在", "NOT_FOUND");
      if (typeof sendReply !== "function") {
        throw new TicketError("消息发送服务未启动", "NOT_CONFIGURED");
      }
      const result = await sendReply(conversation, body, user, { targetLanguage: "auto" });
      messageId = result?.message?.id || null;
      conversation = result?.conversation || conversation;
    }

    const now = nowIso();
    let eventId;
    withTransaction(db, () => {
      const result = db.prepare(
        `INSERT INTO ticket_events
           (ticket_id, actor_id, type, body, visibility, message_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, user.id, visibility === "customer" ? "reply" : "note", body, visibility, messageId, now);
      eventId = Number(result.lastInsertRowid);
      db.prepare(
        `UPDATE tickets
         SET updated_at = ?,
             first_responded_at = CASE WHEN ? = 'customer' AND first_responded_at IS NULL
               THEN ? ELSE first_responded_at END
         WHERE id = ?`
      ).run(now, visibility, now, id);
    });

    const ticket = toTicket(ticketRow(id));
    const event = toEvent(db.prepare(
      `SELECT e.*, u.display_name AS actor_name
       FROM ticket_events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.id = ?`
    ).get(eventId));
    audit(db, user.id, "ticket.comment", "ticket", id, JSON.stringify({ visibility, length: body.length }));
    emit({
      type: "ticket.comment",
      ticket,
      event,
      conversation: conversation || null,
      assigneeId: ticket.assigneeId
    });
    return { ticket, event, conversation: conversation || null };
  }

  function remove(user, id) {
    if (!["admin", "super_admin"].includes(user.role)) throw new TicketError("只有管理员可以删除工单", "FORBIDDEN");
    const row = requireTicket(user, id);
    const ticket = toTicket(row);
    db.prepare("DELETE FROM tickets WHERE id = ?").run(id);
    audit(db, user.id, "ticket.deleted", "ticket", id, JSON.stringify({ ticketNo: ticket.ticketNo }));
    emit({ type: "ticket.removed", ticketId: id, ticket, assigneeId: ticket.assigneeId });
    return { ok: true, ticketId: id };
  }

  function claim(user, id) {
    if (!user || !["admin", "super_admin", "agent"].includes(user.role)) {
      throw new TicketError("没有权限领取工单", "FORBIDDEN");
    }
    const row = requireTicket(user, id, { edit: true });
    if (row.assignee_id === user.id) return toTicket(row);
    if (row.assignee_id) {
      throw new TicketError("工单已被其他客服领取", "CONFLICT");
    }
    const now = nowIso();
    const result = db.prepare(
      "UPDATE tickets SET assignee_id = ?, updated_at = ? WHERE id = ? AND assignee_id IS NULL"
    ).run(user.id, now, id);
    if (!Number(result.changes)) {
      throw new TicketError("工单已被其他客服领取", "CONFLICT");
    }
    addEvent(id, user.id, "claimed", null, user.id, "客服领取工单", now);
    const ticket = toTicket(ticketRow(id));
    audit(db, user.id, "ticket.claimed", "ticket", id, JSON.stringify({ ticketNo: ticket.ticketNo }));
    emit({ type: "ticket.updated", ticket, assigneeId: ticket.assigneeId, previousAssigneeId: null });
    return ticket;
  }

  function batchAssign(user, ticketIds, assigneeId) {
    if (!user || !["admin", "super_admin"].includes(user.role)) {
      throw new TicketError("只有管理员可以批量派单", "FORBIDDEN");
    }
    if (!Array.isArray(ticketIds) || !ticketIds.length) {
      throw new TicketError("请选择要派单的工单");
    }
    const ids = [...new Set(ticketIds.map(id => Number.parseInt(id, 10)))]
      .filter(id => Number.isFinite(id) && id > 0)
      .slice(0, 100);
    if (!ids.length) throw new TicketError("请选择要派单的工单");
    const placeholders = ids.map(() => "?").join(",");
    const scope = scopedWhere(user);
    const rows = db.prepare(
      `SELECT t.* FROM tickets t WHERE t.id IN (${placeholders}) AND ${scope.sql}`
    ).all(...ids, ...scope.params);
    if (rows.length !== ids.length) {
      throw new TicketError("只能给本组的工单派单", "FORBIDDEN");
    }
    const groupIds = [...new Set(rows.map(row =>
      row.group_id === null || row.group_id === undefined ? null : Number(row.group_id)
    ))];
    if (groupIds.length > 1) {
      throw new TicketError("一次只能给同一组的工单派单");
    }
    const targetId = assigneeId === null || assigneeId === undefined || assigneeId === ""
      ? null : validateAssignee(assigneeId, groupIds[0] ?? null);
    const now = nowIso();
    const changed = [];
    withTransaction(db, () => {
      const update = db.prepare("UPDATE tickets SET assignee_id = ?, updated_at = ? WHERE id = ?");
      for (const row of rows) {
        if (row.assignee_id === targetId) continue;
        update.run(targetId, now, row.id);
        addEvent(row.id, user.id, "assignee", row.assignee_id, targetId, "管理员批量派单", now);
        changed.push(row.id);
      }
    });
    for (const id of changed) {
      const ticket = toTicket(ticketRow(id));
      emit({ type: "ticket.updated", ticket, assigneeId: ticket.assigneeId, previousAssigneeId: null });
    }
    audit(db, user.id, "ticket.batch_assigned", "ticket", null, JSON.stringify({
      assigneeId: targetId,
      ticketIds: changed
    }));
    return { updated: changed.length, ticketIds: changed };
  }

  function escalateOverdue() {
    const settings = readTicketAssignmentSettings(db);
    if (!settings.escalateOverdue) return { count: 0, ticketIds: [] };
    const superAdmin = db.prepare(
      "SELECT id, display_name FROM users WHERE role = 'super_admin' AND active = 1 ORDER BY id ASC LIMIT 1"
    ).get();
    const groupLeaderStmt = db.prepare(
      "SELECT id, display_name FROM users WHERE role = 'admin' AND active = 1 AND group_id IS ? ORDER BY id ASC LIMIT 1"
    );
    // 超时工单升级给本组组长；组里没有组长（或平台工单）才退给超管。
    const leaderFor = groupId => (groupId === null || groupId === undefined
      ? null
      : groupLeaderStmt.get(Number(groupId)) || null);
    if (!superAdmin && !db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND active = 1 LIMIT 1").get()) {
      return { count: 0, ticketIds: [] };
    }
    const now = nowIso();
    const rows = db.prepare(
      `SELECT t.*
       FROM tickets t
       LEFT JOIN users a ON a.id = t.assignee_id
       WHERE t.status IN ('new', 'in_progress')
         AND (t.assignee_id IS NULL OR a.role <> 'admin')
         AND t.escalated_at IS NULL
         AND ((t.first_responded_at IS NULL AND t.first_response_due_at IS NOT NULL AND t.first_response_due_at < ?)
           OR (t.resolution_due_at IS NOT NULL AND t.resolution_due_at < ?))`
    ).all(now, now);
    const changed = [];
    withTransaction(db, () => {
      const update = db.prepare(
        "UPDATE tickets SET assignee_id = ?, escalated_at = ?, updated_at = ? WHERE id = ? AND escalated_at IS NULL"
      );
      for (const row of rows) {
        const target = leaderFor(row.group_id) || superAdmin;
        if (!target) continue;
        if (!Number(update.run(target.id, now, now, row.id).changes)) continue;
        addEvent(
          row.id,
          null,
          "escalated",
          row.assignee_id,
          target.id,
          `SLA 超时，自动升级给 ${target.display_name || "管理员"}`,
          now
        );
        changed.push(row.id);
      }
    });
    if (changed.length) {
      audit(db, null, "ticket.escalated", "ticket", null, JSON.stringify({ ticketIds: changed }));
    }
    for (const id of changed) {
      const ticket = toTicket(ticketRow(id));
      emit({ type: "ticket.updated", ticket, assigneeId: ticket.assigneeId, previousAssigneeId: null });
    }
    return { count: changed.length, ticketIds: changed };
  }

  function assignees(user) {
    if (!user || !["admin", "super_admin", "agent"].includes(user.role)) {
      throw new TicketError("没有权限查看负责人列表", "FORBIDDEN");
    }
    const groupId = userGroupId(user);
    const scoped = user.role !== "super_admin";
    return db.prepare(
      `SELECT id, username, display_name, role
       FROM users
       WHERE active = 1 AND role IN ('admin', 'agent')
         ${scoped ? (groupId === null ? "AND group_id IS NULL" : "AND group_id = ?") : ""}
       ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, display_name ASC`
    ).all(...(scoped && groupId !== null ? [groupId] : [])).map(row => ({
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role
    }));
  }

  function listForConversation(user, conversationId) {
    const conversation = db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId);
    if (!conversation) throw new TicketError("会话不存在", "NOT_FOUND");
    if (!["admin", "super_admin"].includes(user.role) && conversation.assignee_id !== user.id) {
      throw new TicketError("没有权限访问这个会话的工单", "FORBIDDEN");
    }
    if (user.role !== "super_admin" && !sameGroup(user, conversation)) {
      throw new TicketError("没有权限访问这个会话的工单", "FORBIDDEN");
    }
    const scope = scopedWhere(user);
    const rows = db.prepare(
      `${TICKET_SELECT}
       WHERE t.conversation_id = ? AND ${scope.sql}
       ORDER BY t.updated_at DESC, t.id DESC`
    ).all(conversationId, ...scope.params);
    return rows.map(toTicket);
  }

  function stats(user) {
    const counts = countsFor(user);
    const scope = scopedWhere(user);
    const statusRows = db.prepare(
      `SELECT status, COUNT(*) AS c FROM tickets t WHERE ${scope.sql} GROUP BY status`
    ).all(...scope.params);
    const priorityRows = db.prepare(
      `SELECT priority, COUNT(*) AS c FROM tickets t WHERE ${scope.sql} GROUP BY priority`
    ).all(...scope.params);
    const byStatus = {};
    const byPriority = {};
    for (const row of statusRows) byStatus[row.status] = Number(row.c || 0);
    for (const row of priorityRows) byPriority[row.priority] = Number(row.c || 0);
    const rows = db.prepare(
      `SELECT created_at, first_responded_at, resolved_at FROM tickets t WHERE ${scope.sql}`
    ).all(...scope.params);
    const firstResponse = [];
    const resolution = [];
    let resolvedToday = 0;
    const today = dayKey(new Date(), config.dayStartHour);
    for (const row of rows) {
      if (row.first_responded_at) {
        firstResponse.push((new Date(row.first_responded_at) - new Date(row.created_at)) / 60000);
      }
      if (row.resolved_at) {
        resolution.push((new Date(row.resolved_at) - new Date(row.created_at)) / 60000);
        if (dayKey(new Date(row.resolved_at), config.dayStartHour) === today) resolvedToday += 1;
      }
    }
    const average = values => values.length
      ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10
      : null;
    return {
      counts,
      byStatus,
      byPriority,
      avgFirstResponseMinutes: average(firstResponse),
      avgResolutionMinutes: average(resolution),
      resolvedToday
    };
  }

  return {
    list,
    get,
    create,
    update,
    addComment,
    remove,
    claim,
    batchAssign,
    escalateOverdue,
    assignees,
    assignmentSettings,
    saveAssignmentSettings,
    listForConversation,
    stats,
    counts: countsFor
  };
}

module.exports = {
  createTicketsService,
  TicketError,
  STATUSES,
  PRIORITIES,
  CATEGORIES,
  SLA
};
