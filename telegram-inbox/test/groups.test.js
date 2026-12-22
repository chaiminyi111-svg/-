const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { autoAssignConversation } = require("../src/assignment");
const { createAccountsService } = require("../src/accounts");

function createConfig(tempDir) {
  return {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "root",
    adminPassword: "root-pass-123",
    adminDisplayName: "超级管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    personalAccountsEnabled: true,
    logLevel: "error"
  };
}

async function startApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-groups-"));
  const config = createConfig(tempDir);
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const logger = createLogger("error");
  const accounts = createAccountsService({ db, config, logger });
  const app = createApp({ db, config, logger, accounts });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    base,
    async close() {
      await new Promise(resolve => server.close(resolve));
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  };
}

async function request(base, pathname, options = {}) {
  const headers = { "content-type": "application/json", ...(options.headers || {}) };
  if (options.cookie) headers.cookie = options.cookie;
  const response = await fetch(base + pathname, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  let data = null;
  try {
    data = await response.json();
  } catch {}
  return { response, data, cookie: response.headers.getSetCookie()[0]?.split(";")[0] || "" };
}

async function login(base, username, password) {
  const result = await request(base, "/api/auth/login", {
    method: "POST",
    body: { username, password }
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.cookie;
}

test("groups, leader invites and group scoped permissions", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");

  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "华东一组" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const groupId = created.data.group.id;
  assert.equal(created.data.group.name, "华东一组");
  assert.equal(created.data.group.leaderId, null);

  const duplicate = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "华东一组" }
  });
  assert.equal(duplicate.response.status, 409);

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  assert.equal(invite.response.status, 201);
  const code = invite.data.invite.code;
  assert.match(code, /^[0-9A-F]{8}$/);

  const register = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code, username: "leader1", password: "leader-pass-1", displayName: "管理员一" }
  });
  assert.equal(register.response.status, 201, JSON.stringify(register.data));
  assert.equal(register.data.user.role, "admin");
  assert.equal(register.data.user.groupId, groupId);
  const leaderCookie = register.cookie;

  const reuse = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code, username: "leader2", password: "leader-pass-2", displayName: "管理员二" }
  });
  assert.equal(reuse.response.status, 400);

  const groups = await request(ctx.base, "/api/groups", { cookie: leaderCookie });
  assert.equal(groups.response.status, 200);
  assert.equal(groups.data.groups.length, 1);
  assert.equal(groups.data.groups[0].leaderId, register.data.user.id);

  const agent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "kefu1", password: "kefu-pass-1", displayName: "客服一", role: "super_admin" }
  });
  assert.equal(agent.response.status, 201, JSON.stringify(agent.data));
  assert.equal(agent.data.user.role, "agent");
  assert.equal(agent.data.user.groupId, groupId);

  const members = await request(ctx.base, "/api/users", { cookie: leaderCookie });
  assert.equal(members.response.status, 200);
  assert.deepEqual(
    members.data.users.map(user => user.username).sort(),
    ["kefu1", "leader1"]
  );

  const allMembers = await request(ctx.base, "/api/users", { cookie: rootCookie });
  assert.deepEqual(
    allMembers.data.users.map(user => user.username).sort(),
    ["kefu1", "leader1", "root"]
  );

  const accountsAllowed = await request(ctx.base, "/api/accounts", { cookie: leaderCookie });
  assert.equal(accountsAllowed.response.status, 200, "管理员可以自己挂聊天工具");
  assert.deepEqual(accountsAllowed.data.accounts, [], "管理员只看得到本组的号");

  const settingsDenied = await request(ctx.base, "/api/admin/assignment", { cookie: leaderCookie });
  assert.equal(settingsDenied.response.status, 403);

  const leaderMembers = await request(ctx.base, "/api/users", { cookie: leaderCookie });
  const agentUser = leaderMembers.data.users.find(user => user.username === "kefu1");
  assert.ok(agentUser, "管理员能看到本组客服");
  const roleDenied = await request(ctx.base, `/api/users/${agentUser.id}`, {
    method: "PATCH",
    cookie: leaderCookie,
    body: { role: "admin" }
  });
  assert.equal(roleDenied.response.status, 403, "管理员不能把成员提升为管理员");
  assert.equal(roleDenied.data.error, "管理员只能把成员设为客服或统计员");

  const createdViewer = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "tongji1", password: "tongji-pass-1", displayName: "统计员一", role: "viewer" }
  });
  assert.equal(createdViewer.response.status, 201, JSON.stringify(createdViewer.data));
  assert.equal(createdViewer.data.user.role, "viewer", "管理员可以创建统计员");
  assert.equal(createdViewer.data.user.groupId, groupId, "管理员创建的统计员归本组");

  const viewerLogin = await request(ctx.base, "/api/auth/login", {
    method: "POST",
    body: { username: "tongji1", password: "tongji-pass-1" }
  });
  assert.equal(viewerLogin.response.status, 200, JSON.stringify(viewerLogin.data));
  assert.equal(viewerLogin.data.user.role, "viewer");
  const viewerCookie = viewerLogin.cookie;

  const otherGroup = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "华东二组" }
  });
  const otherGroupId = otherGroup.data.group.id;
  const otherInvite = await request(ctx.base, `/api/groups/${otherGroupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const otherLeader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: {
      code: otherInvite.data.invite.code,
      username: "leader2",
      password: "leader-pass-2",
      displayName: "管理员二"
    }
  });
  assert.equal(otherLeader.response.status, 201, JSON.stringify(otherLeader.data));
  const otherAgent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: otherLeader.cookie,
    body: { username: "kefu2", password: "kefu-pass-2", displayName: "客服二", role: "agent" }
  });
  assert.equal(otherAgent.response.status, 201, JSON.stringify(otherAgent.data));

  const now = new Date().toISOString();
  const insertConversation = ctx.db.prepare(
    `INSERT INTO conversations
       (telegram_chat_id, title, channel, assignee_id, group_id, status, created_at, updated_at, last_message_at)
     VALUES (?, ?, 'telegram', ?, ?, 'open', ?, ?, ?)`
  );
  insertConversation.run("g1-customer", "一组客户", agentUser.id, groupId, now, now, now);
  insertConversation.run("g2-customer", "二组客户", otherAgent.data.user.id, otherGroupId, now, now, now);

  const viewerStats = await request(ctx.base, "/api/stats?days=1", { cookie: viewerCookie });
  assert.equal(viewerStats.response.status, 200);
  const viewerAgents = viewerStats.data.stats.agents.map(agent => agent.username).sort();
  assert.deepEqual(viewerAgents, ["kefu1", "leader1"], "统计员只看得到本组数据");
  assert.equal(viewerStats.data.stats.totals.assigned, 1, "统计员只统计本组会话");

  const viewerDaily = await request(ctx.base, "/api/stats/team-daily?days=1", { cookie: viewerCookie });
  assert.deepEqual(
    viewerDaily.data.stats.users.map(user => user.username).sort(),
    ["kefu1", "leader1"]
  );

  const viewerCsv = await fetch(ctx.base + "/api/stats/export.csv?days=1", { headers: { cookie: viewerCookie } });
  const csv = await viewerCsv.text();
  assert.equal(viewerCsv.status, 200);
  assert.equal(csv.includes("kefu2"), false, "导出的 CSV 不含其他组");

  const toViewer = await request(ctx.base, `/api/users/${agentUser.id}`, {
    method: "PATCH",
    cookie: leaderCookie,
    body: { role: "viewer" }
  });
  assert.equal(toViewer.response.status, 200, JSON.stringify(toViewer.data));
  assert.equal(toViewer.data.user.role, "viewer", "管理员可以把本组客服改成统计员");

  const backToAgent = await request(ctx.base, `/api/users/${agentUser.id}`, {
    method: "PATCH",
    cookie: leaderCookie,
    body: { role: "agent" }
  });
  assert.equal(backToAgent.response.status, 200, JSON.stringify(backToAgent.data));
  assert.equal(backToAgent.data.user.role, "agent", "管理员可以把统计员改回客服");

  const rootStats = await request(ctx.base, "/api/stats?days=1", { cookie: rootCookie });
  assert.deepEqual(
    rootStats.data.stats.agents.map(agent => agent.username).sort(),
    ["kefu1", "kefu2", "leader1", "leader2", "root"],
    "超级管理员看到全部"
  );

  const assignment = await request(ctx.base, `/api/groups/${groupId}/assignment`, {
    method: "PUT",
    cookie: leaderCookie,
    body: { enabled: true, strategy: "round_robin", maxActive: 5 }
  });
  assert.equal(assignment.response.status, 200, JSON.stringify(assignment.data));
  assert.equal(assignment.data.assignment.strategy, "round_robin");

  const stored = await request(ctx.base, `/api/groups/${groupId}/assignment`, { cookie: leaderCookie });
  assert.equal(stored.data.assignment.enabled, true);
  assert.equal(stored.data.assignment.maxActive, 5);
});

test("other groups cannot be managed by a group leader", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const first = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "A 组" }
  });
  const second = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "B 组" }
  });

  const inviteA = await request(ctx.base, `/api/groups/${first.data.group.id}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leaderA = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: inviteA.data.invite.code, username: "leaderA", password: "leaderA-pass" }
  });
  const cookieA = leaderA.cookie;

  const foreignUser = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "b-agent", password: "b-agent-pass", displayName: "B 客服", groupId: second.data.group.id }
  });
  assert.equal(foreignUser.response.status, 201);
  const foreignId = foreignUser.data.user.id;

  const patchForeign = await request(ctx.base, `/api/users/${foreignId}`, {
    method: "PATCH",
    cookie: cookieA,
    body: { active: false }
  });
  assert.equal(patchForeign.response.status, 403);

  const resetForeign = await request(ctx.base, `/api/users/${foreignId}/password`, {
    method: "POST",
    cookie: cookieA,
    body: { password: "hacked-pass-1" }
  });
  assert.equal(resetForeign.response.status, 403);

  const assignmentForeign = await request(ctx.base, `/api/groups/${second.data.group.id}/assignment`, {
    method: "PUT",
    cookie: cookieA,
    body: { enabled: true }
  });
  assert.equal(assignmentForeign.response.status, 403);

  const createGroupDenied = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: cookieA,
    body: { name: "C 组" }
  });
  assert.equal(createGroupDenied.response.status, 403);
});

test("group assignment rules route new conversations to the group agents only", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "分配组" }
  });
  const groupId = group.data.group.id;

  const inGroup = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "in-agent", password: "in-agent-pass", displayName: "组内客服", groupId }
  });
  await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "out-agent", password: "out-agent-pass", displayName: "组外客服" }
  });

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "assign-leader", password: "assign-leader-pass" }
  });
  const leaderCookie = leader.cookie;

  const rootAttempt = await request(ctx.base, `/api/groups/${groupId}/assignment`, {
    method: "PUT",
    cookie: rootCookie,
    body: { enabled: true, strategy: "round_robin", maxActive: 0 }
  });
  assert.equal(rootAttempt.response.status, 403, "组内接待规则超级管理员只读");

  const saved = await request(ctx.base, `/api/groups/${groupId}/assignment`, {
    method: "PUT",
    cookie: leaderCookie,
    body: { enabled: true, strategy: "round_robin", maxActive: 0 }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));

  const now = new Date().toISOString();
  const conversationId = Number(
    ctx.db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, status, group_id, created_at, updated_at)
       VALUES ('tg:9001', 'telegram', '组内新客户', 'open', ?, ?, ?)`
    ).run(groupId, now, now).lastInsertRowid
  );

  const assigned = autoAssignConversation(ctx.db, conversationId, {});
  assert.ok(assigned);
  assert.equal(assigned.id, inGroup.data.user.id);

  const outConversation = Number(
    ctx.db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
       VALUES ('tg:9002', 'telegram', '无分组客户', 'open', ?, ?)`
    ).run(now, now).lastInsertRowid
  );
  const unassigned = autoAssignConversation(ctx.db, outConversation, {});
  assert.equal(unassigned, null);
});

test("group leaders only see their own group statistics", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const groupA = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "统计 A 组" }
  });
  const groupB = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "统计 B 组" }
  });
  const groupAId = groupA.data.group.id;
  const groupBId = groupB.data.group.id;

  const invite = await request(ctx.base, `/api/groups/${groupAId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leaderA = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "leaderA", password: "leaderA-pass" }
  });

  await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "agentA", password: "agentA-pass", displayName: "A 客服", groupId: groupAId }
  });
  await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "agentB", password: "agentB-pass", displayName: "B 客服", groupId: groupBId }
  });

  const now = new Date().toISOString();
  ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, group_id, created_at, updated_at)
     VALUES ('tg:8101', 'telegram', 'A 组客户', 'open', ?, ?, ?)`
  ).run(groupAId, now, now);
  ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, group_id, created_at, updated_at)
     VALUES ('tg:8102', 'telegram', 'B 组客户', 'open', ?, ?, ?)`
  ).run(groupBId, now, now);

  const leaderStats = await request(ctx.base, "/api/stats?days=1", { cookie: leaderA.cookie });
  assert.equal(leaderStats.response.status, 200);
  assert.deepEqual(
    leaderStats.data.stats.agents.map(agent => agent.username).sort(),
    ["agentA", "leaderA"]
  );
  assert.equal(leaderStats.data.stats.totals.conversations, 1);

  const leaderLeads = await request(ctx.base, "/api/stats/leads?days=1", { cookie: leaderA.cookie });
  assert.equal(leaderLeads.response.status, 200);
  assert.equal(leaderLeads.data.leads.total, 1);

  const rootLeads = await request(ctx.base, "/api/stats/leads?days=1", { cookie: rootCookie });
  assert.equal(rootLeads.data.leads.total, 2);

  const rootStats = await request(ctx.base, "/api/stats?days=1", { cookie: rootCookie });
  assert.equal(rootStats.data.stats.totals.conversations, 2);
  assert.deepEqual(
    rootStats.data.stats.agents.map(agent => agent.username).sort(),
    ["agentA", "agentB", "leaderA", "root"]
  );
});

test("channel accounts carry their group onto conversations", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "账号分组" }
  });
  const groupId = group.data.group.id;

  const now = new Date().toISOString();
  const accountId = Number(ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
     VALUES ('telegram_user', 1, '飞机号 1', '/tmp/fake', ?, ?)`
  ).run(now, now).lastInsertRowid);

  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, account_id, created_at, updated_at)
     VALUES ('tg:9001', 'telegram', '账号客户', 'open', ?, ?, ?)`
  ).run(accountId, now, now).lastInsertRowid);

  const before = ctx.db.prepare("SELECT group_id FROM conversations WHERE id = ?").get(conversationId);
  assert.equal(before.group_id, null);

  const bound = await request(ctx.base, `/api/accounts/${accountId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { groupId }
  });
  assert.equal(bound.response.status, 200, JSON.stringify(bound.data));
  assert.equal(bound.data.account.groupId, groupId);
  assert.equal(bound.data.account.groupName, "账号分组");

  const after = ctx.db.prepare("SELECT group_id FROM conversations WHERE id = ?").get(conversationId);
  assert.equal(after.group_id, groupId);

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "acctLeader", password: "acctLeader-pass" }
  });
  const leaderList = await request(ctx.base, "/api/conversations", { cookie: leader.cookie });
  assert.equal(leaderList.response.status, 200);
  assert.equal(leaderList.data.items.some(item => item.id === conversationId), true);

  const denied = await request(ctx.base, `/api/accounts/${accountId}`, {
    method: "PATCH",
    cookie: leader.cookie,
    body: { groupId: null }
  });
  assert.equal(denied.response.status, 403);

  const badGroup = await request(ctx.base, `/api/accounts/${accountId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { groupId: 9999 }
  });
  assert.equal(badGroup.response.status, 404);
});

test("group leader can create at most groupAgentLimit agents, super admin is unlimited", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "一号组" }
  });
  const groupId = created.data.group.id;
  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const register = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "leader9", password: "leader-pass-9", displayName: "管理员九" }
  });
  const leaderCookie = register.cookie;

  const limit = 5;
  for (let i = 1; i <= limit; i += 1) {
    const ok = await request(ctx.base, "/api/users", {
      method: "POST",
      cookie: leaderCookie,
      body: { username: `kehu${i}`, displayName: `客服${i}`, password: "agent-pass-123", role: "agent" }
    });
    assert.equal(ok.response.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.user.groupId, groupId);
    assert.equal(ok.data.user.role, "agent");
  }

  const blocked = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "kehu6", displayName: "客服6", password: "agent-pass-123", role: "agent" }
  });
  assert.equal(blocked.response.status, 409);
  assert.match(blocked.data.error, /上限/);

  const byRoot = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "kehu6", displayName: "客服6", password: "agent-pass-123", role: "agent", groupId }
  });
  assert.equal(byRoot.response.status, 201, JSON.stringify(byRoot.data));

  const me = await request(ctx.base, "/api/auth/me", { cookie: leaderCookie });
  assert.equal(me.data.agentLimit, 5);
});

test("leader handover invite replaces the group leader and demotes the old one", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "三号组" }
  });
  const groupId = created.data.group.id;

  const first = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const firstRegister = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: first.data.invite.code, username: "oldleader", password: "leader-pass-old", displayName: "老管理员" }
  });
  assert.equal(firstRegister.response.status, 201, JSON.stringify(firstRegister.data));
  const oldLeaderId = firstRegister.data.user.id;

  const stale = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const handover = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie,
    body: { asLeader: true }
  });
  assert.equal(handover.response.status, 201);
  assert.equal(handover.data.invite.asLeader, true);

  const staleUse = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: stale.data.invite.code, username: "staleleader", password: "leader-pass-st", displayName: "作废码" }
  });
  assert.equal(staleUse.response.status, 400, "旧邀请码应被换管理员操作作废");

  const handoverRegister = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: handover.data.invite.code, username: "newleader", password: "leader-pass-new", displayName: "新管理员" }
  });
  assert.equal(handoverRegister.response.status, 201, JSON.stringify(handoverRegister.data));
  assert.equal(handoverRegister.data.user.role, "admin");

  const groups = await request(ctx.base, "/api/groups", { cookie: rootCookie });
  const group = groups.data.groups.find(item => item.id === groupId);
  assert.equal(group.leaderId, handoverRegister.data.user.id);
  assert.equal(group.leaderName, "新管理员");

  const users = await request(ctx.base, "/api/users", { cookie: rootCookie });
  const oldLeader = users.data.users.find(user => user.id === oldLeaderId);
  assert.equal(oldLeader.role, "agent");
});

test("creating a new invite revokes the previous pending code of the group", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "四号组" }
  });
  const groupId = created.data.group.id;

  const first = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const second = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  assert.equal(second.response.status, 201);
  assert.notEqual(first.data.invite.code, second.data.invite.code);

  const staleUse = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: first.data.invite.code, username: "staleone", password: "stale-pass-1", displayName: "旧码" }
  });
  assert.equal(staleUse.response.status, 400);
  assert.match(staleUse.data.error, /作废/);

  const freshUse = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: second.data.invite.code, username: "freshtwo", password: "fresh-pass-1", displayName: "新码" }
  });
  assert.equal(freshUse.response.status, 201, JSON.stringify(freshUse.data));
});

test("super admin deletes a group with name confirmation, leader cannot", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "待删组" }
  });
  const groupId = created.data.group.id;

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "delleader", password: "leader-pass-del", displayName: "待删管理员" }
  });
  const leaderCookie = leader.cookie;

  const denied = await request(ctx.base, `/api/groups/${groupId}`, {
    method: "DELETE",
    cookie: leaderCookie,
    body: { name: "待删组" }
  });
  assert.equal(denied.response.status, 403);

  const wrongName = await request(ctx.base, `/api/groups/${groupId}`, {
    method: "DELETE",
    cookie: rootCookie,
    body: { name: "写错的组名" }
  });
  assert.equal(wrongName.response.status, 400);

  const missingName = await request(ctx.base, `/api/groups/${groupId}`, {
    method: "DELETE",
    cookie: rootCookie,
    body: {}
  });
  assert.equal(missingName.response.status, 400);

  const deleted = await request(ctx.base, `/api/groups/${groupId}`, {
    method: "DELETE",
    cookie: rootCookie,
    body: { name: "待删组" }
  });
  assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
  assert.equal(deleted.data.result.users, 1);

  const groups = await request(ctx.base, "/api/groups", { cookie: rootCookie });
  assert.equal(groups.data.groups.some(item => item.id === groupId), false);

  const users = await request(ctx.base, "/api/users", { cookie: rootCookie });
  const leaderUser = users.data.users.find(user => user.id === leader.data.user.id);
  assert.equal(leaderUser.groupId, null);

  const invites = await request(ctx.base, `/api/groups/${groupId}/invites`, { cookie: rootCookie });
  assert.equal(invites.response.status, 404);
});

test("super admin can assign a group leader directly without an invite", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "五号组" }
  });
  const groupId = created.data.group.id;

  const agent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "promote-me", displayName: "小张", password: "agent-pass-1", role: "agent" }
  });
  assert.equal(agent.response.status, 201, JSON.stringify(agent.data));
  const agentId = agent.data.user.id;
  assert.equal(agent.data.user.role, "agent");

  const assigned = await request(ctx.base, `/api/groups/${groupId}/leader`, {
    method: "POST",
    cookie: rootCookie,
    body: { userId: agentId }
  });
  assert.equal(assigned.response.status, 200, JSON.stringify(assigned.data));
  assert.equal(assigned.data.group.leaderId, agentId);

  let users = await request(ctx.base, "/api/users", { cookie: rootCookie });
  let promoted = users.data.users.find(user => user.id === agentId);
  assert.equal(promoted.role, "admin");
  assert.equal(promoted.groupId, groupId);

  const leaderCookie = await login(ctx.base, "promote-me", "agent-pass-1");
  const leaderMe = await request(ctx.base, "/api/auth/me", { cookie: leaderCookie });
  assert.equal(leaderMe.data.user.role, "admin");

  const agent2 = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "promote-two", displayName: "小李", password: "agent-pass-2", role: "agent" }
  });
  const swapped = await request(ctx.base, `/api/groups/${groupId}/leader`, {
    method: "POST",
    cookie: rootCookie,
    body: { userId: agent2.data.user.id }
  });
  assert.equal(swapped.response.status, 200, JSON.stringify(swapped.data));

  users = await request(ctx.base, "/api/users", { cookie: rootCookie });
  promoted = users.data.users.find(user => user.id === agentId);
  assert.equal(promoted.role, "agent", "被替换的管理员应降为客服");
  const kicked = await request(ctx.base, "/api/auth/me", { cookie: leaderCookie });
  assert.equal(kicked.response.status, 401, "被替换的管理员应被踢下线");

  const cleared = await request(ctx.base, `/api/groups/${groupId}/leader`, {
    method: "POST",
    cookie: rootCookie,
    body: { userId: null }
  });
  assert.equal(cleared.response.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.group.leaderId, null);

  const leaderDenied = await request(ctx.base, `/api/groups/${groupId}/leader`, {
    method: "POST",
    cookie: rootCookie,
    body: { userId: 1 }
  });
  assert.equal(leaderDenied.response.status, 400, "超级管理员不能兼任管理员");
});

test("a freshly created invite stays valid and is returned by the invite list", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "六号组" }
  });
  const groupId = created.data.group.id;

  const first = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie,
    body: { asLeader: true }
  });
  assert.equal(first.response.status, 201);

  const listed = await request(ctx.base, `/api/groups/${groupId}/invites`, { cookie: rootCookie });
  const fresh = listed.data.invites.find(item => item.code === first.data.invite.code);
  assert.ok(fresh, "新生成的邀请码应出现在列表里");
  assert.equal(fresh.revokedAt, null);
  assert.equal(fresh.usedAt, null);
  assert.equal(fresh.asLeader, true);

  const groups = await request(ctx.base, "/api/groups", { cookie: rootCookie });
  const group = groups.data.groups.find(item => item.id === groupId);
  assert.equal(group.pendingInvites, 1);

  const second = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie,
    body: { asLeader: true }
  });
  const afterSecond = await request(ctx.base, `/api/groups/${groupId}/invites`, { cookie: rootCookie });
  const stillFresh = afterSecond.data.invites.find(item => item.code === second.data.invite.code);
  assert.equal(stillFresh.revokedAt, null, "第二张码本身不能被作废");
  const superseded = afterSecond.data.invites.find(item => item.code === first.data.invite.code);
  assert.ok(superseded.revokedAt, "前一张码应被作废");
  const groupsAfter = await request(ctx.base, "/api/groups", { cookie: rootCookie });
  assert.equal(groupsAfter.data.groups.find(item => item.id === groupId).pendingInvites, 1);
});

test("a conversation on a group's account inherits the group and auto-assigns to that group's agent", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "group-account-"));
  const db = openDatabase(path.join(tempDir, "test.db"));
  const now = new Date().toISOString();
  try {
    const rules = JSON.stringify({ enabled: true, strategy: "least_active", maxActive: 5 });
    const groupA = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一号组', 1, ?, ?, ?)"
    ).run(rules, now, now).lastInsertRowid);
    const groupB = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('二号组', 1, '', ?, ?)"
    ).run(now, now).lastInsertRowid);

    const insertUser = db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES (?, ?, 'x', 'agent', 1, ?, ?, ?)`
    );
    const agentA = Number(insertUser.run("agent-a", "A 组客服", groupA, now, now).lastInsertRowid);
    insertUser.run("agent-b", "B 组客服", groupB, now, now);

    const accountA = Number(db.prepare(
      `INSERT INTO channel_accounts (channel, owner_id, label, session_path, group_id, created_at, updated_at)
       VALUES ('telegram_user', 1, '一号组接单号', '/tmp/session-a', ?, ?, ?)`
    ).run(groupA, now, now).lastInsertRowid);

    const conversationId = Number(db.prepare(
      `INSERT INTO conversations
         (telegram_chat_id, channel, account_id, chat_type, title, status,
          last_message_at, last_message_preview, last_message_direction, unread_count, created_at, updated_at)
       VALUES ('tg-1', 'telegram', ?, 'private', '客户甲', 'open', ?, '你好', 'in', 1, ?, ?)`
    ).run(accountA, now, now, now).lastInsertRowid);

    const conversation = db.prepare("SELECT group_id, assignee_id FROM conversations WHERE id = ?").get(conversationId);
    assert.equal(conversation.group_id, groupA, "会话应继承接单号所属分组");

    autoAssignConversation(db, conversationId, {});
    const assigned = db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(conversationId);
    assert.equal(assigned.assignee_id, agentA, "只能派给本组客服");
  } finally {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("only the super admin can delete a conversation", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "A 组" }
  });
  const groupId = group.data.group.id;
  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "leaderA", password: "leaderA-pass" }
  });
  const leaderCookie = leader.cookie;

  const now = new Date().toISOString();
  const ownConversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, group_id, created_at, updated_at, last_message_at)
     VALUES ('leader-own-chat', 'telegram', 'private', '本组客户', 'closed', ?, ?, ?, ?)`
  ).run(groupId, now, now, now).lastInsertRowid);
  const foreignGroup = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "B 组" }
  });
  const foreignConversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, group_id, created_at, updated_at, last_message_at)
     VALUES ('leader-foreign-chat', 'telegram', 'private', '他组客户', 'closed', ?, ?, ?, ?)`
  ).run(foreignGroup.data.group.id, now, now, now).lastInsertRowid);

  const deleteOwn = await request(ctx.base, `/api/conversations/${ownConversationId}`, {
    method: "DELETE",
    cookie: leaderCookie
  });
  assert.equal(deleteOwn.response.status, 403);
  const deleteForeign = await request(ctx.base, `/api/conversations/${foreignConversationId}`, {
    method: "DELETE",
    cookie: leaderCookie
  });
  assert.equal(deleteForeign.response.status, 403);
  assert.ok(
    ctx.db.prepare("SELECT id FROM conversations WHERE id = ?").get(ownConversationId),
    "组长删除被拒后会话必须还在"
  );

  const closeInstead = await request(ctx.base, `/api/conversations/${ownConversationId}`, {
    method: "PATCH",
    cookie: leaderCookie,
    body: { status: "closed" }
  });
  assert.equal(closeInstead.response.status, 200);

  const deleteByRoot = await request(ctx.base, `/api/conversations/${ownConversationId}`, {
    method: "DELETE",
    cookie: rootCookie
  });
  assert.equal(deleteByRoot.response.status, 200);
  assert.equal(ctx.db.prepare("SELECT id FROM conversations WHERE id = ?").get(ownConversationId), undefined);
});

test("a conversation can only be assigned to agents of its own group", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const createGroupWithAgent = async (name, username) => {
    const group = await request(ctx.base, "/api/groups", {
      method: "POST",
      cookie: rootCookie,
      body: { name }
    });
    const groupId = group.data.group.id;
    const agent = await request(ctx.base, "/api/users", {
      method: "POST",
      cookie: rootCookie,
      body: { username, password: `${username}-pass`, displayName: username, groupId }
    });
    const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
      method: "POST",
      cookie: rootCookie
    });
    const leader = await request(ctx.base, "/api/auth/register", {
      method: "POST",
      body: { code: invite.data.invite.code, username: `${username}-leader`, password: `${username}-leader-pass` }
    });
    return { groupId, agentId: agent.data.user.id, leaderCookie: leader.cookie };
  };

  const groupA = await createGroupWithAgent("指派A组", "assign-a");
  const groupB = await createGroupWithAgent("指派B组", "assign-b");

  const now = new Date().toISOString();
  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, group_id, created_at, updated_at, last_message_at)
     VALUES ('assign-group-chat', 'telegram', 'private', 'A组客户', 'open', ?, ?, ?, ?)`
  ).run(groupA.groupId, now, now, now).lastInsertRowid);

  const crossGroup = await request(ctx.base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: groupA.leaderCookie,
    body: { assigneeId: groupB.agentId }
  });
  assert.equal(crossGroup.response.status, 400, JSON.stringify(crossGroup.data));
  const afterCross = ctx.db.prepare(
    "SELECT assignee_id, group_id FROM conversations WHERE id = ?"
  ).get(conversationId);
  assert.equal(afterCross.assignee_id, null);
  assert.equal(afterCross.group_id, groupA.groupId, "跨组指派不能把会话搬到别组");

  const rootCross = await request(ctx.base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { assigneeId: groupB.agentId }
  });
  assert.equal(rootCross.response.status, 400, "超管能派单，但客服仍然只能接本组的会话");
  assert.equal(rootCross.data.error, "只能分配给本组的客服");

  const rootSameGroup = await request(ctx.base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { assigneeId: groupA.agentId }
  });
  assert.equal(rootSameGroup.response.status, 200, "超管也排班，可以直接把会话派给本组客服");

  // 超管自己也是接单人：在线时会被自动派单，手动指派同样要能落到自己头上
  const rootMe = await request(ctx.base, "/api/auth/me", { cookie: rootCookie });
  const rootSelf = await request(ctx.base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { assigneeId: rootMe.data.user.id }
  });
  assert.equal(rootSelf.response.status, 200, JSON.stringify(rootSelf.data));
  assert.equal(rootSelf.data.conversation.assigneeId, rootMe.data.user.id);

  const ungroupedId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, created_at, updated_at, last_message_at)
     VALUES ('assign-ungrouped-chat', 'telegram', 'private', '无组客户', 'open', ?, ?, ?)`
  ).run(now, now, now).lastInsertRowid);
  const rootUngrouped = await request(ctx.base, `/api/conversations/${ungroupedId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { assigneeId: groupA.agentId }
  });
  assert.equal(rootUngrouped.response.status, 400, "无分组会话只能派给无分组客服");
  const ungroupedAgent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "assign-loose", password: "loose-pass-1", displayName: "无组客服" }
  });
  const rootUngroupedOk = await request(ctx.base, `/api/conversations/${ungroupedId}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { assigneeId: ungroupedAgent.data.user.id }
  });
  assert.equal(rootUngroupedOk.response.status, 200, "无分组会话由超管兜底派单");
  assert.equal(rootUngroupedOk.data.conversation.assigneeId, ungroupedAgent.data.user.id);

  const ownGroup = await request(ctx.base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: groupA.leaderCookie,
    body: { assigneeId: groupA.agentId }
  });
  assert.equal(ownGroup.response.status, 200, JSON.stringify(ownGroup.data));
  const afterOwn = ctx.db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(conversationId);
  assert.equal(afterOwn.assignee_id, groupA.agentId);
});

test("a leader without a group sees no data from other groups", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "有数据组" }
  });
  const groupId = group.data.group.id;

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "leader9", password: "leader-pass-9", displayName: "组长九" }
  });

  const now = new Date().toISOString();
  ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, group_id, created_at, updated_at)
     VALUES ('tg:7001', 'telegram', '组内客户', 'open', ?, ?, ?)`
  ).run(groupId, now, now);

  const lone = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "lone1", password: "lone-pass-1", displayName: "独立管理员", role: "agent" }
  });
  assert.equal(lone.response.status, 201, JSON.stringify(lone.data));
  assert.equal(lone.data.user.groupId, null);

  const promoted = await request(ctx.base, `/api/users/${lone.data.user.id}`, {
    method: "PATCH",
    cookie: rootCookie,
    body: { role: "admin" }
  });
  assert.equal(promoted.response.status, 200, JSON.stringify(promoted.data));
  assert.equal(promoted.data.user.role, "admin");

  const loneCookie = await login(ctx.base, "lone1", "lone-pass-1");

  const conversations = await request(ctx.base, "/api/conversations?scope=all", { cookie: loneCookie });
  assert.equal(conversations.response.status, 200);
  assert.deepEqual(conversations.data.items, [], "没有分组就看不到任何会话");

  const users = await request(ctx.base, "/api/users", { cookie: loneCookie });
  assert.equal(users.response.status, 200);
  assert.deepEqual(users.data.users, [], "没有分组就看不到任何成员");

  const stats = await request(ctx.base, "/api/stats", { cookie: loneCookie });
  assert.equal(stats.response.status, 200);
  assert.equal(stats.data.stats.totals.conversations, 0, "没有分组就统计不到别的组的会话");

  const globalSettings = await request(ctx.base, "/api/admin/assignment", {
    method: "POST",
    cookie: loneCookie,
    body: { enabled: true, strategy: "round_robin", maxActive: 5 }
  });
  assert.equal(globalSettings.response.status, 403, "平台默认分配只能超级管理员改");
});

test("分组没配接待上限时沿用全局设置，用户接口下发同一个 capacity", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "容量组" }
  });
  const groupId = group.data.group.id;

  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "cap-leader", password: "cap-leader-pass", displayName: "容量组长" }
  });
  assert.equal(leader.response.status, 201, JSON.stringify(leader.data));
  const agent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leader.cookie,
    body: { username: "cap-agent", password: "cap-agent-pass", displayName: "容量客服", role: "agent" }
  });
  assert.equal(agent.response.status, 201, JSON.stringify(agent.data));

  const globalSaved = await request(ctx.base, "/api/admin/assignment", {
    method: "POST",
    cookie: rootCookie,
    body: { enabled: false, strategy: "least_active", maxActive: 4 }
  });
  assert.equal(globalSaved.response.status, 200, JSON.stringify(globalSaved.data));

  const groupRules = await request(ctx.base, `/api/groups/${groupId}/assignment`, { cookie: leader.cookie });
  assert.equal(groupRules.response.status, 200, JSON.stringify(groupRules.data));
  assert.equal(groupRules.data.assignment.maxActive, 4, "组里没单独配过，读出来的是全局上限而不是 0");

  const users = await request(ctx.base, "/api/users?includeInactive=1", { cookie: leader.cookie });
  const row = users.data.users.find(user => user.username === "cap-agent");
  assert.equal(row.capacity, 4, "派单下拉拿到的 capacity 和服务端拦截用的上限一致");

  const ownRules = await request(ctx.base, `/api/groups/${groupId}/assignment`, {
    method: "PUT",
    cookie: leader.cookie,
    body: { enabled: false, strategy: "least_active", maxActive: 1 }
  });
  assert.equal(ownRules.response.status, 200, JSON.stringify(ownRules.data));
  const afterOwn = await request(ctx.base, "/api/users?includeInactive=1", { cookie: leader.cookie });
  assert.equal(
    afterOwn.data.users.find(user => user.username === "cap-agent").capacity,
    1,
    "组里配了自己的上限后以组为准"
  );
});

test("组长能设本组默认回复语言，别的组改不了", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const makeGroup = async name => {
    const created = await request(ctx.base, "/api/groups", {
      method: "POST", cookie: rootCookie, body: { name }
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const invite = await request(ctx.base, `/api/groups/${created.data.group.id}/invites`, {
      method: "POST", cookie: rootCookie
    });
    return { id: created.data.group.id, code: invite.data.invite.code };
  };

  const east = await makeGroup("华东一组");
  const west = await makeGroup("华西一组");
  const eastLeader = await request(ctx.base, "/api/auth/register", {
    method: "POST", body: { code: east.code, username: "east1", password: "east-pass-1", displayName: "华东一号" }
  });
  const westLeader = await request(ctx.base, "/api/auth/register", {
    method: "POST", body: { code: west.code, username: "west1", password: "west-pass-1", displayName: "华西一号" }
  });

  assert.equal(eastLeader.data.user.groupReplyLanguage, "auto", "默认跟随客户");

  const saved = await request(ctx.base, `/api/groups/${east.id}/reply-language`, {
    method: "PUT", cookie: eastLeader.cookie, body: { language: "zh-CN" }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.group.defaultReplyLanguage, "zh-CN");

  const groups = await request(ctx.base, "/api/groups", { cookie: eastLeader.cookie });
  assert.equal(groups.data.groups[0].defaultReplyLanguage, "zh-CN");

  const me = await request(ctx.base, "/api/auth/me", { cookie: eastLeader.cookie });
  assert.equal(me.data.user.groupReplyLanguage, "zh-CN", "刷新页面后前端要能拿到本组默认语言");

  const otherGroup = await request(ctx.base, `/api/groups/${west.id}/reply-language`, {
    method: "PUT", cookie: eastLeader.cookie, body: { language: "en" }
  });
  assert.equal(otherGroup.response.status, 403, "不能改别的组");

  const westMe = await request(ctx.base, "/api/auth/me", { cookie: westLeader.cookie });
  assert.equal(westMe.data.user.groupReplyLanguage, "auto", "别的组没被连带改掉");

  const bogus = await request(ctx.base, `/api/groups/${east.id}/reply-language`, {
    method: "PUT", cookie: eastLeader.cookie, body: { language: "klingon" }
  });
  assert.equal(bogus.response.status, 400);

  const reset = await request(ctx.base, `/api/groups/${east.id}/reply-language`, {
    method: "PUT", cookie: eastLeader.cookie, body: { language: "auto" }
  });
  assert.equal(reset.response.status, 200);
  assert.equal(reset.data.group.defaultReplyLanguage, "auto");
});

test("super admin can chime in anywhere, leaders still reply only to their own chats", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const group = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "插话测试组" }
  });
  const groupId = group.data.group.id;
  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const leader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "reply-leader", password: "leader-pass-1", displayName: "组长甲" }
  });
  assert.equal(leader.response.status, 201, JSON.stringify(leader.data));
  const leaderCookie = leader.cookie;
  const leaderId = leader.data.user.id;

  const agent = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: rootCookie,
    body: { username: "reply-agent", password: "agent-pass-1", displayName: "客服甲", groupId }
  });
  assert.equal(agent.response.status, 201, JSON.stringify(agent.data));

  const now = new Date().toISOString();
  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations
       (telegram_chat_id, channel, chat_type, title, status, group_id, assignee_id, assigned_at, created_at, updated_at, last_message_at)
     VALUES ('reply-check-1', 'telegram', 'private', '客户X', 'open', ?, ?, ?, ?, ?, ?)`
  ).run(groupId, agent.data.user.id, now, now, now, now).lastInsertRowid);

  const leaderBlocked = await request(ctx.base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie: leaderCookie,
    body: { text: "组长插话" }
  });
  assert.equal(leaderBlocked.response.status, 403, JSON.stringify(leaderBlocked.data));
  assert.match(leaderBlocked.data.error, /只有对方可以回复/);

  const superAllowed = await request(ctx.base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie: rootCookie,
    body: { text: "超管插话" }
  });
  assert.notEqual(superAllowed.response.status, 403, JSON.stringify(superAllowed.data));

  // 超管列表要带上是哪个管理员在带这条会话，前端按管理员折叠
  const list = await request(ctx.base, "/api/conversations?scope=all&status=all", { cookie: rootCookie });
  assert.equal(list.response.status, 200, JSON.stringify(list.data));
  const item = list.data.items.find(entry => entry.id === conversationId);
  assert.ok(item, "超管能看到这条会话");
  assert.equal(item.groupLeaderId, leaderId);
  assert.equal(item.groupLeaderName, "组长甲");
  assert.equal(item.groupLeaderUsername, "reply-leader");
});

test("组长自己给本组设地区，会话按它算国家和时区", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const rootCookie = await login(ctx.base, "root", "root-pass-123");

  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "秘鲁组" }
  });
  const groupId = created.data.group.id;
  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, { method: "POST", cookie: rootCookie });
  const register = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "peleader", password: "pe-pass-123", displayName: "秘鲁组长" }
  });
  const leaderCookie = register.cookie;
  assert.equal(register.data.user.groupId, groupId);

  const saved = await request(ctx.base, `/api/groups/${groupId}/region`, {
    method: "PUT",
    cookie: leaderCookie,
    body: { region: "America/Lima" }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.group.defaultRegion, "America/Lima");

  const bad = await request(ctx.base, `/api/groups/${groupId}/region`, {
    method: "PUT",
    cookie: leaderCookie,
    body: { region: "Mars/Olympus" }
  });
  assert.equal(bad.response.status, 400);

  const now = new Date().toISOString();
  const conversationId = Number(
    ctx.db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, detected_language, group_id,
        last_message_at, created_at, updated_at)
       VALUES ('waweb:1:35742784995411@lid', 'whatsapp_web', 'private', '西语客户', 'open', 'es', ?, ?, ?, ?)`
    ).run(groupId, now, now, now).lastInsertRowid
  );
  const list = await request(ctx.base, "/api/conversations?mode=shared", { cookie: rootCookie });
  const row = list.data.items.find(item => item.id === conversationId);
  assert.deepEqual(row.groupRegion, { country: "秘鲁", tz: "America/Lima" });

  // 别的组的组长改不了这组
  const other = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: rootCookie,
    body: { name: "别的组" }
  });
  const otherInvite = await request(ctx.base, `/api/groups/${other.data.group.id}/invites`, {
    method: "POST",
    cookie: rootCookie
  });
  const otherLeader = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: otherInvite.data.invite.code, username: "otherleader", password: "other-pass-1", displayName: "别的组长" }
  });
  const forbidden = await request(ctx.base, `/api/groups/${groupId}/region`, {
    method: "PUT",
    cookie: otherLeader.cookie,
    body: { region: "Asia/Bangkok" }
  });
  assert.equal(forbidden.response.status, 403);
  const stillPeru = ctx.db.prepare("SELECT default_region FROM groups WHERE id = ?").get(groupId);
  assert.equal(stillPeru.default_region, "America/Lima");
});
