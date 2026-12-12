const { getSetting, setSetting } = require("./db");
const { nowIso } = require("./util");

const SETTING_KEY = "assignment_settings";
const MAX_ACTIVE_LIMIT = 50;

function normalizeMaxActive(value, fallback = 1) {
  const parsed = Number.parseInt(value, 10);
  const base = Number.isFinite(parsed) ? parsed : fallback;
  // 0 = 不限制接待人数，其余夹在 1..MAX_ACTIVE_LIMIT
  if (base <= 0) return 0;
  return Math.min(base, MAX_ACTIVE_LIMIT);
}

function readSettings(db, config = {}, groupId = null) {
  if (groupId) {
    const group = db.prepare("SELECT assignment_json FROM groups WHERE id = ?").get(groupId);
    // 分组没单独配过（空字符串）就沿用全局设置：以前这里直接回落到代码默认值，
    // 管理员在「派单设置」里把上限改成 5，分组里的客服还是卡在 1
    if (group?.assignment_json) return parseGroupSettings(group.assignment_json, config);
  }
  const defaults = {
    enabled: Boolean(config.autoAssign),
    strategy: config.autoAssignStrategy || "least_active",
    maxActive: normalizeMaxActive(config.agentMaxActive, 1)
  };
  const raw = getSetting(db, SETTING_KEY, null);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw);
    return {
      enabled: parsed.enabled === undefined ? defaults.enabled : Boolean(parsed.enabled),
      strategy: ["least_active", "round_robin"].includes(parsed.strategy)
        ? parsed.strategy
        : defaults.strategy,
      maxActive: normalizeMaxActive(parsed.maxActive, defaults.maxActive)
    };
  } catch {
    return defaults;
  }
}

function parseGroupSettings(raw, config = {}) {
  const defaults = {
    enabled: Boolean(config.autoAssign),
    strategy: config.autoAssignStrategy || "least_active",
    maxActive: normalizeMaxActive(config.agentMaxActive, 1)
  };
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw);
    return {
      enabled: Boolean(parsed.enabled),
      strategy: ["least_active", "round_robin"].includes(parsed.strategy) ? parsed.strategy : "least_active",
      maxActive: normalizeMaxActive(parsed.maxActive, defaults.maxActive)
    };
  } catch {
    return defaults;
  }
}

function saveSettings(db, settings) {
  const next = {
    enabled: Boolean(settings.enabled),
    strategy: ["least_active", "round_robin"].includes(settings.strategy)
      ? settings.strategy
      : "least_active",
    maxActive: normalizeMaxActive(settings.maxActive, 1)
  };
  setSetting(db, SETTING_KEY, JSON.stringify(next));
  return next;
}

function autoAssignConversation(db, conversationId, config = {}, options = {}) {
  const conversation = db.prepare("SELECT id, group_id FROM conversations WHERE id = ?").get(conversationId);
  if (!conversation) return null;
  const groupId = conversation.group_id || null;
  const settings = groupId ? readSettings(db, config, groupId) : readSettings(db, config);
  // 手动一键派单不看「自动派单」开关，只看策略和每人上限
  if (!settings.enabled && !options.ignoreEnabled) return null;

  const strategy = options.strategy || settings.strategy;
  const order = strategy === "round_robin" ? "u.id ASC" : "active ASC, u.id ASC";
  // strictGroup：没有分组归属的会话只派给同样没有分组的客服，和单条派单的规则保持一致
  const groupFilter = groupId ? "AND u.group_id = ?" : options.strictGroup ? "AND u.group_id IS NULL" : "";
  const agents = db.prepare(
    `SELECT u.id, u.display_name,
            (SELECT COUNT(*) FROM conversations c
             WHERE c.assignee_id = u.id AND c.status != 'closed') AS active
     FROM users u
     WHERE u.active = 1 AND u.role = 'agent' ${groupFilter}
     ORDER BY ${order}`
  ).all(...(groupId ? [groupId] : [])).filter(
    agent => !settings.maxActive || Number(agent.active) < settings.maxActive
  );

  if (!agents.length) return null;

  let chosen;
  if (strategy === "round_robin") {
    const cursorKey = groupId ? `auto_assign_cursor_group_${groupId}` : "auto_assign_cursor";
    const cursor = Number(getSetting(db, cursorKey, "0")) || 0;
    chosen = agents[cursor % agents.length];
    setSetting(db, cursorKey, String((cursor + 1) % agents.length));
  } else {
    chosen = agents[0];
  }

  const now = nowIso();
  const result = db.prepare(
    `UPDATE conversations
     SET assignee_id = ?, assigned_at = ?, updated_at = ?
     WHERE id = ? AND assignee_id IS NULL`
  ).run(chosen.id, now, now, conversationId);

  if (!Number(result.changes)) return null;
  return { id: chosen.id, displayName: chosen.display_name };
}

function assignMany(db, conversationIds, config = {}, options = {}) {
  const assigned = [];
  const skipped = [];
  // 只派「待处理且没人接」的会话：已派单的不重派，已关闭的不动
  const eligible = db.prepare(
    "SELECT 1 AS ok FROM conversations WHERE id = ? AND status = 'open' AND assignee_id IS NULL"
  );
  for (const id of conversationIds) {
    if (!eligible.get(Number(id))) {
      skipped.push(Number(id));
      continue;
    }
    const agent = autoAssignConversation(db, id, config, options);
    if (agent) {
      assigned.push({ conversationId: Number(id), agentId: agent.id, agentName: agent.displayName });
    } else {
      skipped.push(Number(id));
    }
  }
  return { assigned, skipped };
}

function agentCapacity(db, agentId, excludeIds = []) {
  const exclude = excludeIds.map(Number).filter(Boolean);
  const placeholders = exclude.map(() => "?").join(", ");
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM conversations
     WHERE assignee_id = ? AND status != 'closed'
       ${exclude.length ? `AND id NOT IN (${placeholders})` : ""}`
  ).get(agentId, ...exclude);
  return Number(row?.c || 0);
}

function capacityLimitFor(db, config = {}, agent) {
  const settings = readSettings(db, config, agent?.group_id || null);
  return settings.maxActive;
}

module.exports = {
  agentCapacity,
  assignMany,
  capacityLimitFor,
  normalizeMaxActive,
  readSettings,
  saveSettings,
  autoAssignConversation
};
