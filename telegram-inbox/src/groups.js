const crypto = require("node:crypto");
const { audit, withTransaction } = require("./db");
const { hashPassword, destroyUserSessions } = require("./auth");
const { nowIso } = require("./util");
const { PLAN_TIERS, DEFAULT_PLAN_MONTHS, normalizeTier, addMonths, describePlan } = require("./plans");
const { configDefaults, mergeSettings, readSettings } = require("./assignment");
const { LANGUAGES } = require("./translate");
const { isRegionTz } = require("./regions");

// 「auto」= 跟随客户说的语言，其余必须是翻译支持的语言码
const REPLY_LANGUAGE_CODES = new Set(["auto", ...LANGUAGES.map(item => item.code)]);

const DEFAULT_ASSIGNMENT = { enabled: false, strategy: "least_active", maxActive: 0 };

function normalizeName(name) {
  return String(name || "").trim().slice(0, 40);
}

function parseAssignment(raw) {
  if (!raw) return { ...DEFAULT_ASSIGNMENT };
  try {
    return mergeSettings(configDefaults({}), JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ASSIGNMENT };
  }
}

function listGroups(db) {
  const rows = db.prepare(
    `SELECT g.*, u.display_name AS leader_name, u.username AS leader_username,
            (SELECT COUNT(*) FROM users m WHERE m.group_id = g.id AND m.active = 1) AS member_count,
            (SELECT COUNT(*) FROM users m WHERE m.group_id = g.id AND m.role = 'agent' AND m.active = 1) AS agent_count,
            (SELECT COUNT(*) FROM invites i WHERE i.group_id = g.id AND i.used_at IS NULL AND i.revoked_at IS NULL) AS pending_invites
       FROM groups g
       LEFT JOIN users u ON u.id = g.leader_id
      ORDER BY g.active DESC, g.id ASC`
  ).all();
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    leaderId: row.leader_id || null,
    leaderName: row.leader_name || "",
    leaderUsername: row.leader_username || "",
    active: Boolean(row.active),
    memberCount: Number(row.member_count || 0),
    agentCount: Number(row.agent_count || 0),
    pendingInvites: Number(row.pending_invites || 0),
    assignment: parseAssignment(row.assignment_json),
    defaultReplyLanguage: row.default_reply_language || "auto",
    defaultRegion: row.default_region || "",
    plan: describePlan(row),
    createdAt: row.created_at
  }));
}

function getGroup(db, id) {
  return db.prepare("SELECT * FROM groups WHERE id = ?").get(id) || null;
}

function createGroup(db, actor, input) {
  const name = normalizeName(input?.name);
  if (!name) throw Object.assign(new Error("分组名称不能为空"), { code: "INVALID" });
  const now = nowIso();
  let id;
  try {
    id = Number(
      db.prepare(
        "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
      ).run(name, now, now).lastInsertRowid
    );
  } catch (error) {
    if (String(error.message).includes("UNIQUE")) {
      throw Object.assign(new Error("分组名称已存在"), { code: "DUPLICATE" });
    }
    throw error;
  }
  audit(db, actor.id, "group.created", "group", id, JSON.stringify({ name }));
  return listGroups(db).find(group => group.id === id);
}

function setGroupPlan(db, actor, id, input) {
  const group = getGroup(db, id);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });

  const hasTier = Object.prototype.hasOwnProperty.call(input || {}, "tier");
  const tier = hasTier ? normalizeTier(input.tier) : normalizeTier(group.plan_tier);
  if (hasTier && tier === null && input.tier !== null && input.tier !== "" && input.tier !== undefined) {
    throw Object.assign(
      new Error(`套餐档位不合法，可选：${PLAN_TIERS.join(" / ")}`),
      { code: "INVALID" }
    );
  }

  let expiresAt = group.plan_expires_at || null;
  if (input?.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== "") {
    const parsed = new Date(String(input.expiresAt));
    if (Number.isNaN(parsed.getTime())) {
      throw Object.assign(new Error("到期时间格式不正确"), { code: "INVALID" });
    }
    expiresAt = parsed.toISOString();
  }

  const months = input?.months === undefined
    ? (hasTier && tier && input?.expiresAt === undefined ? DEFAULT_PLAN_MONTHS : 0)
    : Number(input.months);
  if (!Number.isFinite(months) || months < 0 || months > 60) {
    throw Object.assign(new Error("续期月数需为 0-60"), { code: "INVALID" });
  }
  if (months > 0 && tier) {
    const base = expiresAt && expiresAt > nowIso() ? expiresAt : nowIso();
    expiresAt = addMonths(base, months);
  }
  if (!tier) expiresAt = null;

  db.prepare("UPDATE groups SET plan_tier = ?, plan_expires_at = ?, updated_at = ? WHERE id = ?")
    .run(tier, expiresAt, nowIso(), id);
  audit(db, actor.id, "group.plan", "group", id, JSON.stringify({ tier, expiresAt, months }));
  return listGroups(db).find(item => item.id === id);
}

function updateGroup(db, actor, id, input) {
  const group = getGroup(db, id);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const name = input?.name === undefined ? group.name : normalizeName(input.name);
  if (!name) throw Object.assign(new Error("分组名称不能为空"), { code: "INVALID" });
  const active = input?.active === undefined ? Boolean(group.active) : Boolean(input.active);
  const leaderId = input?.leaderId === undefined ? group.leader_id : input.leaderId ? Number(input.leaderId) : null;

  if (leaderId) {
    const leader = db.prepare("SELECT id, role, group_id FROM users WHERE id = ?").get(leaderId);
    if (!leader) throw Object.assign(new Error("管理员账号不存在"), { code: "INVALID" });
    if (!["admin", "super_admin"].includes(leader.role)) {
      throw Object.assign(new Error("只能把管理员角色的账号设为分组管理员"), { code: "INVALID" });
    }
  }

  db.prepare("UPDATE groups SET name = ?, active = ?, leader_id = ?, updated_at = ? WHERE id = ?")
    .run(name, active ? 1 : 0, leaderId, nowIso(), id);
  if (leaderId) {
    db.prepare("UPDATE users SET group_id = ?, updated_at = ? WHERE id = ?").run(id, nowIso(), leaderId);
  }
  audit(db, actor.id, "group.updated", "group", id, JSON.stringify({ name, active, leaderId }));
  return listGroups(db).find(item => item.id === id);
}

function setGroupLeader(db, actor, groupId, userId) {
  const group = getGroup(db, groupId);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const now = nowIso();
  const previousLeaderId = group.leader_id ? Number(group.leader_id) : null;
  const targetId = userId === null || userId === undefined || userId === "" ? null : Number(userId);

  if (targetId) {
    const target = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId);
    if (!target) throw Object.assign(new Error("账号不存在"), { code: "INVALID" });
    if (!target.active) throw Object.assign(new Error("该账号已停用，请先启用"), { code: "INVALID" });
    if (target.role === "super_admin") {
      throw Object.assign(new Error("超级管理员不能兼任分组管理员"), { code: "INVALID" });
    }
  }

  withTransaction(db, () => {
    db.prepare("UPDATE groups SET leader_id = ?, updated_at = ? WHERE id = ?").run(targetId, now, groupId);
    if (targetId) {
      db.prepare("UPDATE users SET role = 'admin', group_id = ?, updated_at = ? WHERE id = ?")
        .run(groupId, now, targetId);
    }
    if (previousLeaderId && previousLeaderId !== targetId) {
      const prev = db.prepare("SELECT role FROM users WHERE id = ?").get(previousLeaderId);
      if (prev && prev.role === "admin") {
        db.prepare("UPDATE users SET role = 'agent', updated_at = ? WHERE id = ?").run(now, previousLeaderId);
        destroyUserSessions(db, previousLeaderId);
      }
    }
  });

  audit(db, actor.id, "group.leader_assigned", "group", groupId, JSON.stringify({
    groupId,
    previousLeaderId,
    leaderId: targetId
  }));
  return listGroups(db).find(item => item.id === groupId);
}

function readGroupAssignment(db, groupId, config = {}) {
  const group = getGroup(db, groupId);
  // 分组没单独配过就沿用全局设置，别显示成 0（服务端按全局上限放行，界面显示 0 会误导组长）
  if (!group?.assignment_json) return readSettings(db, config, groupId);
  return parseAssignment(group.assignment_json);
}

function saveGroupAssignment(db, actor, groupId, settings) {
  const group = getGroup(db, groupId);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const next = mergeSettings(configDefaults({}), settings || {});
  db.prepare("UPDATE groups SET assignment_json = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(next), nowIso(), groupId);
  audit(db, actor.id, "group.assignment_updated", "group", groupId, JSON.stringify(next));
  return next;
}

function setGroupReplyLanguage(db, actor, groupId, language) {
  const group = getGroup(db, groupId);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const code = String(language || "").trim();
  if (!REPLY_LANGUAGE_CODES.has(code)) {
    throw Object.assign(new Error("不支持这个回复语言"), { code: "INVALID" });
  }
  db.prepare("UPDATE groups SET default_reply_language = ?, updated_at = ? WHERE id = ?")
    .run(code, nowIso(), groupId);
  audit(db, actor.id, "group.reply_language", "group", groupId, code);
  return listGroups(db).find(item => item.id === groupId);
}

// 本组接哪个国家：组长自己设，客户没手机号时按它算当地时间和国家
function setGroupRegion(db, actor, groupId, regionTz) {
  const group = getGroup(db, groupId);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const next = String(regionTz || "").trim();
  if (next && !isRegionTz(next)) throw Object.assign(new Error("地区不正确"), { code: "INVALID" });
  db.prepare("UPDATE groups SET default_region = ?, updated_at = ? WHERE id = ?")
    .run(next || null, nowIso(), groupId);
  audit(db, actor.id, "group.region", "group", groupId, next || "cleared");
  return listGroups(db).find(item => item.id === groupId);
}

function createInvite(db, actor, groupId, options = {}) {
  const group = getGroup(db, groupId);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const asLeader = Boolean(options.asLeader);
  const code = crypto.randomBytes(4).toString("hex").toUpperCase();
  const now = nowIso();
  const superseded = db.prepare("SELECT id, code FROM invites WHERE group_id = ? AND used_at IS NULL AND revoked_at IS NULL").all(groupId);
  db.prepare("UPDATE invites SET revoked_at = ? WHERE group_id = ? AND used_at IS NULL AND revoked_at IS NULL").run(now, groupId);
  if (superseded.length) {
    audit(db, actor.id, "invite.superseded", "group", groupId, JSON.stringify({
      codes: superseded.map(item => item.code)
    }));
  }
  const id = Number(
    db.prepare(
      "INSERT INTO invites (code, group_id, role, as_leader, created_by, created_at) VALUES (?, ?, 'admin', ?, ?, ?)"
    ).run(code, groupId, asLeader ? 1 : 0, actor.id, now).lastInsertRowid
  );
  audit(db, actor.id, "invite.created", "invite", id, JSON.stringify({ groupId, asLeader }));
  return { id, code, groupId, asLeader };
}

function deleteGroup(db, actor, id, input = {}) {
  const group = getGroup(db, id);
  if (!group) throw Object.assign(new Error("分组不存在"), { code: "NOT_FOUND" });
  const expected = String(input?.name || "").trim();
  if (!expected) throw Object.assign(new Error("请输入分组名称以确认删除"), { code: "INVALID" });
  if (expected !== group.name) throw Object.assign(new Error("分组名称不匹配，删除已取消"), { code: "INVALID" });
  const now = nowIso();
  const stats = withTransaction(db, () => {
    const users = Number(db.prepare("UPDATE users SET group_id = NULL, updated_at = ? WHERE group_id = ?").run(now, id).changes);
    const conversations = Number(db.prepare("UPDATE conversations SET group_id = NULL, updated_at = ? WHERE group_id = ?").run(now, id).changes);
    const accounts = Number(db.prepare("UPDATE channel_accounts SET group_id = NULL, updated_at = ? WHERE group_id = ?").run(now, id).changes);
    const invites = Number(db.prepare("DELETE FROM invites WHERE group_id = ?").run(id).changes);
    db.prepare("DELETE FROM groups WHERE id = ?").run(id);
    return { users, conversations, accounts, invites };
  });
  audit(db, actor.id, "group.deleted", "group", id, JSON.stringify({ name: group.name, ...stats }));
  return { ok: true, name: group.name, ...stats };
}

function listInvites(db, groupId = null) {
  const where = groupId ? "WHERE i.group_id = ?" : "";
  const params = groupId ? [groupId] : [];
  return db.prepare(
    `SELECT i.*, g.name AS group_name, u.display_name AS used_by_name
       FROM invites i
       LEFT JOIN groups g ON g.id = i.group_id
       LEFT JOIN users u ON u.id = i.used_by
       ${where}
      ORDER BY i.id DESC LIMIT 100`
  ).all(...params).map(row => ({
    id: row.id,
    code: row.code,
    groupId: row.group_id,
    groupName: row.group_name || "",
    usedAt: row.used_at || null,
    usedByName: row.used_by_name || "",
    revokedAt: row.revoked_at || null,
    asLeader: Boolean(row.as_leader),
    createdAt: row.created_at
  }));
}

function revokeInvite(db, actor, id) {
  const result = db.prepare("DELETE FROM invites WHERE id = ? AND used_at IS NULL").run(id);
  if (!Number(result.changes)) throw Object.assign(new Error("邀请码不存在或已使用"), { code: "NOT_FOUND" });
  audit(db, actor.id, "invite.revoked", "invite", id, null);
  return { ok: true };
}

function registerWithInvite(db, input) {
  const code = String(input?.code || "").trim().toUpperCase();
  const username = String(input?.username || "").trim();
  const displayName = String(input?.displayName || "").trim() || username;
  const password = String(input?.password || "");

  if (!code) throw Object.assign(new Error("请输入邀请码"), { code: "INVALID" });
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
    throw Object.assign(new Error("用户名需为 3-32 位字母、数字、下划线、点或短横线"), { code: "INVALID" });
  }
  if (!displayName || displayName.length > 40) {
    throw Object.assign(new Error("显示名称需为 1-40 个字符"), { code: "INVALID" });
  }
  if (password.length < 8) throw Object.assign(new Error("密码至少 8 位"), { code: "INVALID" });

  return withTransaction(db, () => {
    const invite = db.prepare("SELECT * FROM invites WHERE code = ?").get(code);
    if (!invite) throw Object.assign(new Error("邀请码无效"), { code: "INVALID" });
    if (invite.used_at) throw Object.assign(new Error("邀请码已被使用"), { code: "INVALID" });
    if (invite.revoked_at) throw Object.assign(new Error("邀请码已作废，请向超级管理员索要新码"), { code: "INVALID" });
    const group = getGroup(db, invite.group_id);
    if (!group || !group.active) throw Object.assign(new Error("分组已停用"), { code: "INVALID" });
    if (db.prepare("SELECT id FROM users WHERE username = ?").get(username)) {
      throw Object.assign(new Error("用户名已存在"), { code: "DUPLICATE" });
    }

    const now = nowIso();
    const userId = Number(
      db.prepare(
        `INSERT INTO users
           (username, display_name, password_hash, role, active, ai_allowed, ai_enabled, ai_mode, group_id, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', 1, 1, 0, 'auto', ?, ?, ?)`
      ).run(username, displayName, hashPassword(password), group.id, now, now).lastInsertRowid
    );
    db.prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?").run(now, userId, invite.id);
    const previousLeaderId = group.leader_id ? Number(group.leader_id) : null;
    const takeOver = Boolean(invite.as_leader) || !previousLeaderId;
    if (takeOver) {
      db.prepare("UPDATE groups SET leader_id = ?, updated_at = ? WHERE id = ?").run(userId, now, group.id);
      if (previousLeaderId && previousLeaderId !== userId) {
        const prev = db.prepare("SELECT * FROM users WHERE id = ?").get(previousLeaderId);
        if (prev && prev.role === "admin") {
          db.prepare("UPDATE users SET role = 'agent', updated_at = ? WHERE id = ?").run(now, previousLeaderId);
          destroyUserSessions(db, previousLeaderId);
          audit(db, userId, "group.leader_replaced", "group", group.id, JSON.stringify({
            groupId: group.id,
            previousLeaderId,
            previousLeader: prev.username,
            newLeaderId: userId
          }));
        }
      }
    }
    audit(db, userId, "invite.redeemed", "invite", invite.id, JSON.stringify({ groupId: group.id, username }));
    return db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  });
}

module.exports = {
  setGroupPlan,
  listGroups,
  getGroup,
  createGroup,
  updateGroup,
  readGroupAssignment,
  saveGroupAssignment,
  createInvite,
  deleteGroup,
  setGroupLeader,
  setGroupReplyLanguage,
  setGroupRegion,
  listInvites,
  revokeInvite,
  registerWithInvite
};
