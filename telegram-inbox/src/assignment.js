const { getSetting, setSetting } = require("./db");
const { nowIso } = require("./util");

const SETTING_KEY = "assignment_settings";
const MAX_ACTIVE_LIMIT = 50;
const MAX_ESCALATE_MINUTES = 24 * 60;
const STRATEGIES = ["least_active", "round_robin", "least_backlog"];

function normalizeStrategy(value, fallback = "least_active") {
  return STRATEGIES.includes(value) ? value : fallback;
}

function normalizeEscalate(value, fallback = 0) {
  const parsed = Number.parseInt(value, 10);
  const base = Number.isFinite(parsed) ? parsed : fallback;
  if (base <= 0) return 0;
  return Math.min(base, MAX_ESCALATE_MINUTES);
}

// 派单规则：渠道或标签命中就先派给指定客服，没命中再走策略
function normalizeRules(raw) {
  if (!Array.isArray(raw)) return [];
  const rules = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const agentId = Number.parseInt(item.agentId, 10);
    if (!Number.isFinite(agentId) || agentId <= 0) continue;
    const channel = String(item.channel || "").trim();
    const tag = String(item.tag || "").trim();
    if (!channel && !tag) continue;
    rules.push({ channel, tag, agentId });
  }
  return rules.slice(0, 50);
}

function normalizeMaxActive(value, fallback = 1) {
  const parsed = Number.parseInt(value, 10);
  const base = Number.isFinite(parsed) ? parsed : fallback;
  // 0 = 不限制接待人数，其余夹在 1..MAX_ACTIVE_LIMIT
  if (base <= 0) return 0;
  return Math.min(base, MAX_ACTIVE_LIMIT);
}

function configDefaults(config = {}) {
  return {
    enabled: Boolean(config.autoAssign),
    strategy: normalizeStrategy(config.autoAssignStrategy),
    maxActive: normalizeMaxActive(config.agentMaxActive, 1),
    // 默认只派给在线的客服：人不在，派过去也没人接
    onlineOnly: config.autoAssignOnlineOnly !== false,
    rules: [],
    escalateMinutes: 0
  };
}

function mergeSettings(defaults, parsed) {
  const source = parsed && typeof parsed === "object" ? parsed : {};
  return {
    enabled: source.enabled === undefined ? defaults.enabled : Boolean(source.enabled),
    strategy: normalizeStrategy(source.strategy, defaults.strategy),
    maxActive: normalizeMaxActive(source.maxActive, defaults.maxActive),
    onlineOnly: source.onlineOnly === undefined ? defaults.onlineOnly : Boolean(source.onlineOnly),
    rules: source.rules === undefined ? defaults.rules : normalizeRules(source.rules),
    escalateMinutes: normalizeEscalate(source.escalateMinutes, defaults.escalateMinutes)
  };
}

function readGlobalSettings(db, config = {}) {
  const defaults = configDefaults(config);
  const raw = getSetting(db, SETTING_KEY, null);
  if (!raw) return defaults;
  try {
    return mergeSettings(defaults, JSON.parse(raw));
  } catch {
    return defaults;
  }
}

function readSettings(db, config = {}, groupId = null) {
  const global = readGlobalSettings(db, config);
  if (!groupId) return global;
  const group = db.prepare("SELECT assignment_json FROM groups WHERE id = ?").get(groupId);
  // 分组没单独配过（空字符串）就沿用全局设置；配过也只覆盖显式写了的字段，
  // 这样全局新加的「在线优先 / 规则 / 超时升级」分组里也能生效
  if (!group?.assignment_json) return global;
  try {
    return mergeSettings(global, JSON.parse(group.assignment_json));
  } catch {
    return global;
  }
}

function parseGroupSettings(raw, config = {}) {
  const defaults = configDefaults(config);
  if (!raw) return defaults;
  try {
    return mergeSettings(defaults, JSON.parse(raw));
  } catch {
    return defaults;
  }
}

function saveSettings(db, settings) {
  const next = mergeSettings(configDefaults({}), settings);
  setSetting(db, SETTING_KEY, JSON.stringify(next));
  return next;
}

function parseTags(raw) {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.map(tag => String(tag).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function ruleAgentId(settings, conversation) {
  const rules = Array.isArray(settings.rules) ? settings.rules : [];
  if (!rules.length) return null;
  const channel = String(conversation.channel || "");
  const tags = parseTags(conversation.tags_json).map(tag => tag.toLowerCase());
  for (const rule of rules) {
    if (rule.channel && rule.channel !== channel) continue;
    if (rule.tag && !tags.includes(rule.tag.toLowerCase())) continue;
    return Number(rule.agentId);
  }
  return null;
}

// 在线 = 还有 SSE 长连接。取不到名单时返回 null，调用方按“未知”处理，不硬拦。
function onlineAgentIds(broadcaster) {
  try {
    const ids = broadcaster?.onlineUserIds?.();
    if (!ids) return null;
    return ids instanceof Set ? ids : new Set(ids);
  } catch {
    return null;
  }
}

function autoAssignConversation(db, conversationId, config = {}, options = {}) {
  const conversation = db.prepare(
    "SELECT id, group_id, channel, tags_json FROM conversations WHERE id = ?"
  ).get(conversationId);
  if (!conversation) return null;
  const groupId = conversation.group_id || null;
  const settings = groupId ? readSettings(db, config, groupId) : readSettings(db, config);
  // 手动一键派单不看「自动派单」开关，只看策略和每人上限
  if (!settings.enabled && !options.ignoreEnabled) return null;

  const strategy = normalizeStrategy(options.strategy, settings.strategy);
  const order = strategy === "round_robin" ? "u.id ASC" : "active ASC, u.id ASC";
  // strictGroup：没有分组归属的会话只派给同样没有分组的客服，和单条派单的规则保持一致
  const groupFilter = groupId ? "AND u.group_id = ?" : options.strictGroup ? "AND u.group_id IS NULL" : "";
  const exclude = new Set((options.excludeAgentIds || []).map(Number).filter(Boolean));
  const online = options.onlineIds ? new Set([...options.onlineIds].map(Number)) : null;
  const hasActiveAgent = () => Boolean(db.prepare(
    `SELECT 1 AS ok FROM users u WHERE u.active = 1 AND u.role = 'agent' ${groupFilter} LIMIT 1`
  ).get(...(groupId ? [groupId] : [])));
  const loadCandidates = roles => db.prepare(
    `SELECT u.id, u.display_name,
            (SELECT COUNT(*) FROM conversations c
             WHERE c.assignee_id = u.id AND c.status != 'closed') AS active,
            (SELECT COALESCE(SUM(c.unread_count), 0) FROM conversations c
             WHERE c.assignee_id = u.id AND c.status != 'closed') AS backlog
     FROM users u
     WHERE u.active = 1 AND u.role IN (${roles}) ${groupFilter}
     ORDER BY ${order}`
  ).all(...(groupId ? [groupId] : [])).map(agent => ({
    ...agent,
    active: Number(agent.active),
    backlog: Number(agent.backlog),
    score: Number(agent.active) * 2 + Number(agent.backlog)
  })).filter(agent => {
    if (exclude.has(agent.id)) return false;
    if (settings.onlineOnly && online && !online.has(agent.id)) return false;
    return !settings.maxActive || agent.active < settings.maxActive;
  });

  let candidates = loadCandidates("'agent'");
  // 本组一个启用中的客服都没有（全员停用 / 一个都没建）时，退给本组管理员，否则新客户会一直挂着没人接。
  // 客服只是不在线不算：那种情况按「只派在线」等客服上线，不把客户堆给组长。
  if (!candidates.length && !hasActiveAgent()) candidates = loadCandidates("'admin'");

  // least_backlog：会话数算两份、未读算一份，谁手上「事最多」谁排后面。
  // 在 JS 里排序：ORDER BY 里写表达式时 SQLite 会优先解析成 users.active 列而不是别名
  if (strategy === "least_backlog") {
    candidates.sort((a, b) => a.score - b.score || a.id - b.id);
  }

  if (!candidates.length) return null;

  const preferredId = ruleAgentId(settings, conversation);
  const preferred = preferredId ? candidates.find(agent => agent.id === preferredId) : null;

  let chosen;
  if (preferred) {
    chosen = preferred;
  } else if (strategy === "round_robin") {
    const cursorKey = groupId ? `auto_assign_cursor_group_${groupId}` : "auto_assign_cursor";
    const cursor = Number(getSetting(db, cursorKey, "0")) || 0;
    chosen = candidates[cursor % candidates.length];
    setSetting(db, cursorKey, String((cursor + 1) % candidates.length));
  } else {
    chosen = candidates[0];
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
  configDefaults,
  mergeSettings,
  normalizeEscalate,
  normalizeRules,
  normalizeStrategy,
  capacityLimitFor,
  normalizeMaxActive,
  onlineAgentIds,
  readSettings,
  saveSettings,
  autoAssignConversation
};
