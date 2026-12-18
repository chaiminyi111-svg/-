const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { assignMany, autoAssignConversation, saveSettings } = require("../src/assignment");
const { getConversationCounts } = require("../src/store");

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulkassign-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const now = new Date().toISOString();
  const groupId = Number(db.prepare(
    "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一组', 1, '', ?, ?)"
  ).run(now, now).lastInsertRowid);
  const agents = ["甲", "乙", "丙"].map(name => Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES (?, ?, 'x', 'agent', 1, ?, ?, ?)`
  ).run(name, name, groupId, now, now).lastInsertRowid));
  const conversations = [];
  for (let i = 0; i < 4; i += 1) {
    conversations.push(Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, title, status, group_id, created_at, updated_at)
       VALUES (?, ?, 'open', ?, ?, ?)`
    ).run(`chat-${i}`, `客户${i}`, groupId, now, now).lastInsertRowid));
  }
  return { db, groupId, agents, conversations };
}

function assigneeOf(db, id) {
  return db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id;
}

test("一键派单按「手上最少」把会话摊开，不管自动派单开关", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    const { assigned, skipped } = assignMany(db, conversations, {}, { ignoreEnabled: true, strategy: "least_active" });
    assert.equal(assigned.length, 4);
    assert.equal(skipped.length, 0);
    const counts = agents.map(id => db.prepare(
      "SELECT COUNT(*) c FROM conversations WHERE assignee_id = ? AND status != 'closed'"
    ).get(id).c);
    assert.deepEqual(counts.map(Number), [2, 1, 1], "4 个会话应尽量摊平");
  } finally {
    db.close();
  }
});

test("一键派单按「轮流」按顺序轮着分", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    const { assigned } = assignMany(db, conversations, {}, { ignoreEnabled: true, strategy: "round_robin" });
    assert.deepEqual(
      assigned.map(item => item.agentId),
      [agents[0], agents[1], agents[2], agents[0]]
    );
  } finally {
    db.close();
  }
});

test("一键派单遵守每人接待上限，满了就跳过", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 1 });
    const { assigned, skipped } = assignMany(db, conversations, {}, { ignoreEnabled: true, strategy: "least_active" });
    assert.equal(assigned.length, 3);
    assert.deepEqual(skipped, [conversations[3]]);
    assert.equal(assigneeOf(db, conversations[3]), null);
    for (const id of agents) {
      assert.equal(db.prepare(
        "SELECT COUNT(*) c FROM conversations WHERE assignee_id = ? AND status != 'closed'"
      ).get(id).c, 1);
    }
  } finally {
    db.close();
  }
});

test("已派单或已关闭的会话不会被一键派单改动", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    db.prepare("UPDATE conversations SET assignee_id = ? WHERE id = ?").run(agents[2], conversations[0]);
    db.prepare("UPDATE conversations SET status = 'closed' WHERE id = ?").run(conversations[1]);
    const { assigned, skipped } = assignMany(db, [conversations[0], conversations[1]], {}, {
      ignoreEnabled: true,
      strategy: "least_active"
    });
    assert.equal(assigned.length, 0, "已派单 / 已关闭都不应被重新分配");
    assert.deepEqual(skipped, [conversations[0], conversations[1]]);
    assert.equal(assigneeOf(db, conversations[0]), agents[2]);
    assert.equal(assigneeOf(db, conversations[1]), null);
  } finally {
    db.close();
  }
});

const { bootstrapAdmin } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { createAccountsService } = require("../src/accounts");

async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulkapi-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: dir,
    dbPath: path.join(dir, "test.db"),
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
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const logger = createLogger("error");
  const accounts = createAccountsService({ db, config, logger });
  const app = createApp({ db, config, logger, accounts });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  return {
    db,
    config,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise(resolve => server.close(resolve));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function apiLogin(base, username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie()[0].split(";")[0];
}

test("一键派单接口：组长只能派本组未派单会话，超管只兜底无分组会话", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const now = new Date().toISOString();
  const db = ctx.db;

  const groupId = Number(db.prepare(
    "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一组', 1, '{\"enabled\":false,\"strategy\":\"least_active\",\"maxActive\":0}', ?, ?)"
  ).run(now, now).lastInsertRowid);

  const makeUser = (username, role, group) => Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(username, username, hashPassword("pass-1234"), role, group, now, now).lastInsertRowid);
  makeUser("leader1", "admin", groupId);
  makeUser("agent1", "agent", groupId);
  makeUser("agent2", "agent", groupId);
  makeUser("agent0", "agent", null);

  const insertConversation = (chatId, group, status = "open", assignee = null) => Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, group_id, assignee_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(chatId, chatId, status, group, assignee, now, now).lastInsertRowid);

  const g1 = insertConversation("g-1", groupId);
  const g2 = insertConversation("g-2", groupId);
  const g3 = insertConversation("g-3", groupId);
  const closed = insertConversation("g-closed", groupId, "closed");
  const loose = insertConversation("loose-1", null);

  const leaderCookie = await apiLogin(ctx.base, "leader1", "pass-1234");
  const leaderCall = await fetch(`${ctx.base}/api/conversations/bulk-assign`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: leaderCookie },
    body: JSON.stringify({ strategy: "round_robin" })
  });
  assert.equal(leaderCall.status, 200);
  const leaderResult = await leaderCall.json();
  assert.equal(leaderResult.candidates, 3, "只派本组待处理且未派单的 3 个");
  assert.equal(leaderResult.assigned.length, 3);
  assert.equal(leaderResult.skipped.length, 0);
  const assignees = new Set(leaderResult.assigned.map(item => item.agentId));
  assert.equal(assignees.size, 3, "组长和两个客服一起轮流接单");
  for (const id of [g1, g2, g3]) {
    assert.notEqual(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id, null);
  }
  assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(closed).assignee_id, null);
  assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(loose).assignee_id, null, "别组的会话不该被组长派出去");

  const rootCookie = await apiLogin(ctx.base, "root", "root-pass-123");
  const rootCall = await fetch(`${ctx.base}/api/conversations/bulk-assign`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: rootCookie },
    body: JSON.stringify({ strategy: "least_active" })
  });
  assert.equal(rootCall.status, 200);
  const rootResult = await rootCall.json();
  assert.deepEqual(rootResult.assigned.map(item => item.conversationId), [loose], "超管只兜底没有分组归属的会话");
});

test("least_backlog 策略按未读积压排队", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    // 甲：1 个会话 5 条未读；乙：1 个会话 0 未读；丙：0 个会话
    const now = new Date().toISOString();
    const busy = db.prepare(
      `INSERT INTO conversations (telegram_chat_id, title, status, assignee_id, unread_count, created_at, updated_at)
       VALUES ('busy', '忙的', 'open', ?, 5, ?, ?)`
    );
    busy.run(agents[0], now, now);
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, title, status, assignee_id, unread_count, created_at, updated_at)
       VALUES ('calm', '闲的', 'open', ?, 0, ?, ?)`
    ).run(agents[1], now, now);
    const { assigned } = assignMany(db, [conversations[0]], {}, { ignoreEnabled: true, strategy: "least_backlog" });
    assert.equal(assigned[0].agentId, agents[2], "没有会话的人先接");
  } finally {
    db.close();
  }
});

test("按渠道 / 标签规则优先派给指定客服", () => {
  const { db, agents, conversations } = seed();
  try {
    db.prepare("UPDATE conversations SET channel = 'whatsapp_web' WHERE id = ?").run(conversations[0]);
    db.prepare("UPDATE conversations SET tags_json = '[\"VIP\"]' WHERE id = ?").run(conversations[1]);
    saveSettings(db, {
      enabled: false,
      strategy: "least_active",
      maxActive: 0,
      rules: [
        { channel: "whatsapp_web", agentId: agents[1] },
        { tag: "VIP", agentId: agents[2] }
      ]
    });
    const { assigned } = assignMany(db, conversations, {}, { ignoreEnabled: true });
    const byConversation = new Map(assigned.map(item => [item.conversationId, item.agentId]));
    assert.equal(byConversation.get(conversations[0]), agents[1], "WhatsApp 会话按渠道规则给乙");
    assert.equal(byConversation.get(conversations[1]), agents[2], "VIP 标签会话按标签规则给丙");
  } finally {
    db.close();
  }
});

test("在线优先时离线客服不接单", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0, onlineOnly: true });
    const { assigned, skipped } = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      onlineIds: new Set([agents[1]])
    });
    assert.equal(skipped.length, 0);
    assert.equal(assigned.length, 4, "离线的人不接单，全部落到唯一在线的乙");
    assert.ok(assigned.every(item => item.agentId === agents[1]));
  } finally {
    db.close();
  }
});

test("排除指定客服后派给其他人", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    const { assigned } = assignMany(db, [conversations[0]], {}, {
      ignoreEnabled: true,
      excludeAgentIds: [agents[0], agents[1]]
    });
    assert.equal(assigned[0].agentId, agents[2]);
  } finally {
    db.close();
  }
});

test("默认就只派在线客服：离线的人不接单", () => {
  const { db, agents, conversations } = seed();
  try {
    // 不显式写 onlineOnly，走默认值
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });
    const { assigned } = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      onlineIds: new Set([agents[2]])
    });
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every(item => item.agentId === agents[2]), "只有丙在线，全派给丙");
  } finally {
    db.close();
  }
});

test("没人在线就不派，等人上线再派", () => {
  const { db, agents, conversations } = seed();
  try {
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });
    const empty = assignMany(db, conversations, {}, { ignoreEnabled: true, onlineIds: new Set() });
    assert.equal(empty.assigned.length, 0);
    assert.equal(empty.skipped.length, 4);
    assert.ok(conversations.every(id => assigneeOf(db, id) === null), "全部留待人工或等上线");

    const later = assignMany(db, conversations, {}, { ignoreEnabled: true, onlineIds: new Set([agents[0]]) });
    assert.equal(later.assigned.length, 4, "有人上线后补派");
  } finally {
    db.close();
  }
});

test("组长（管理员）也是接单人：只有组长在线就派给组长", () => {
  const { db, groupId, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    const leaderId = Number(db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('组长', '组长', 'x', 'admin', 1, ?, ?, ?)`
    ).run(groupId, now, now).lastInsertRowid);
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });
    const { assigned } = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      onlineIds: new Set([leaderId])
    });
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every(item => item.agentId === leaderId), "只有组长在线就派给组长");

    // 组长和一个客服都在线：两个人都在候选里，轮着分
    db.prepare("UPDATE conversations SET assignee_id = NULL, assigned_at = NULL").run();
    saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 0 });
    const mixed = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      onlineIds: new Set([leaderId, agents[1]])
    });
    assert.equal(mixed.assigned.length, 4);
    const ids = mixed.assigned.map(item => item.agentId);
    assert.equal(new Set(ids).size, 2, "组长和客服都要分到");
    assert.ok(ids.every(id => id === leaderId || id === agents[1]));
  } finally {
    db.close();
  }
});

test("客服全停用时，一键派单派给本组管理员（组长自己也接单）", () => {
  const { db, groupId, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    db.prepare("UPDATE users SET active = 0 WHERE id IN (?, ?, ?)").run(...agents);
    const leader = Number(db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('leader', '华东', 'x', 'admin', 1, ?, ?, ?)`
    ).run(groupId, now, now).lastInsertRowid);
    db.prepare("UPDATE groups SET leader_id = ? WHERE id = ?").run(leader, groupId);
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });

    const { assigned, skipped } = assignMany(db, conversations, {}, { ignoreEnabled: true, strategy: "least_active" });
    assert.equal(skipped.length, 0);
    assert.equal(assigned.length, conversations.length);
    assert.ok(assigned.every(item => item.agentId === leader), "全都派给本组管理员");
  } finally {
    db.close();
  }
});

test("停用的客服不接单：只在启用中的客服和组长里挑", () => {
  const { db, groupId, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    db.prepare("UPDATE users SET active = 0 WHERE id = ?").run(agents[0]);
    db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('leader', '华东', 'x', 'admin', 1, ?, ?, ?)`
    ).run(groupId, now, now);
    saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 0 });
    const online = new Set([agents[0], agents[1], agents[2]]);
    const picked = conversations.map(id => autoAssignConversation(db, id, {}, { onlineIds: online }));
    assert.ok(picked.every(item => item && item.id !== agents[0]), "停用的客服不接单");
    assert.ok(picked.every(item => [agents[1], agents[2]].includes(item.id)));
  } finally {
    db.close();
  }
});

test("客服全停用时，自动派单兜底给管理员，两人在线就轮流派", () => {
  const { db, groupId, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    db.prepare("UPDATE users SET active = 0 WHERE id IN (?, ?, ?)").run(...agents);
    const leaders = ["华东", "华东二号"].map(name => Number(db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES (?, ?, 'x', 'admin', 1, ?, ?, ?)`
    ).run(name, name, groupId, now, now).lastInsertRowid));
    saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 0 });

    // 两人都在线：按 id 顺序轮流
    const online = new Set(leaders);
    const picked = conversations.map(id => autoAssignConversation(db, id, {}, { onlineIds: online })?.id);
    assert.deepEqual(picked, [leaders[0], leaders[1], leaders[0], leaders[1]], "轮流派发");

    // 只有一个人在线：全给他，不派给离线的
    db.prepare("UPDATE conversations SET assignee_id = NULL, assigned_at = NULL").run();
    const onlySecond = new Set([leaders[1]]);
    const solo = conversations.map(id => autoAssignConversation(db, id, {}, { onlineIds: onlySecond })?.id);
    assert.deepEqual(solo, [leaders[1], leaders[1], leaders[1], leaders[1]], "只派给在线的人");
  } finally {
    db.close();
  }
});

test("未分配计数区分「未分配」和「未分配且待处理」", () => {
  const { db, conversations } = seed();
  try {
    db.prepare("UPDATE conversations SET status = 'closed' WHERE id = ?").run(conversations[0]);
    const counts = getConversationCounts(db, { isAdmin: true });
    assert.equal(counts.unassigned, 4);
    assert.equal(counts.unassignedOpen, 3, "一键派单只派 open 的，按钮数字要按这个来");
  } finally {
    db.close();
  }
});

test("超管在线也排班：和组里的客服一起轮流派", () => {
  const { db, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    const rootId = Number(db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('root', '超管', 'x', 'super_admin', 1, NULL, ?, ?)`
    ).run(now, now).lastInsertRowid);
    saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 0, onlineOnly: true });

    // 超管和甲同时在线：两个人轮着接，不会全压给一个人
    const both = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      strategy: "round_robin",
      onlineIds: new Set([rootId, agents[0]])
    });
    assert.equal(both.assigned.length, 4);
    const ids = both.assigned.map(item => item.agentId);
    assert.ok(ids.every(id => id === rootId || id === agents[0]), "只派给在线的这两个人");
    assert.deepEqual(ids, [agents[0], rootId, agents[0], rootId], "按 id 顺序轮：客服、超管、客服、超管");
    assert.equal(ids.filter(id => id === rootId).length, 2, "超管分到一半");
    assert.equal(ids.filter(id => id === agents[0]).length, 2, "客服分到一半");
  } finally {
    db.close();
  }
});

test("超管不在线时不接单，客户留给在线的客服", () => {
  const { db, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    const rootId = Number(db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('root', '超管', 'x', 'super_admin', 1, NULL, ?, ?)`
    ).run(now, now).lastInsertRowid);
    saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 0, onlineOnly: true });
    const { assigned } = assignMany(db, conversations, {}, {
      ignoreEnabled: true,
      strategy: "round_robin",
      onlineIds: new Set([agents[0]])
    });
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every(item => item.agentId === agents[0]));
    assert.ok(assigned.every(item => item.agentId !== rootId), "超管离线就不该派给他");
  } finally {
    db.close();
  }
});

test("拿不到在线名单时不把客户塞给超管", () => {
  const { db, agents, conversations } = seed();
  try {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('root', '超管', 'x', 'super_admin', 1, NULL, ?, ?)`
    ).run(now, now);
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });
    const { assigned } = assignMany(db, conversations, {}, { ignoreEnabled: true, strategy: "least_active" });
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every(item => agents.includes(item.agentId)), "在线未知时超管不参与，仍由本组客服接");
  } finally {
    db.close();
  }
});
