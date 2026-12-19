const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { autoAssignConversation, saveSettings } = require("../src/assignment");

function config(tempDir) {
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
    logLevel: "error",
    autoAssign: false,
    agentMaxActive: 1
  };
}

async function start() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-capacity-"));
  const cfg = config(tempDir);
  const db = openDatabase(cfg.dbPath);
  bootstrapAdmin(db, cfg);
  const app = createApp({ db, config: cfg, logger: createLogger("error") });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    cfg,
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
  const result = await request(base, "/api/auth/login", { method: "POST", body: { username, password } });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.cookie;
}

test("one agent only holds one open customer at a time", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "solo", displayName: "客服单", password: "solo-pass-1", role: "agent" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const agentId = created.data.user.id;

  const now = new Date().toISOString();
  const insert = ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?)`
  );
  const first = Number(insert.run("tg:cap-1", "客户一", now, now).lastInsertRowid);
  const second = Number(insert.run("tg:cap-2", "客户二", now, now).lastInsertRowid);

  const ok = await request(ctx.base, `/api/conversations/${first}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  assert.equal(ok.response.status, 200, JSON.stringify(ok.data));

  const rejected = await request(ctx.base, `/api/conversations/${second}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  assert.equal(rejected.response.status, 409);
  assert.match(rejected.data.error, /未结束的客户/);
  assert.equal(
    ctx.db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(second).assignee_id,
    null
  );

  await request(ctx.base, `/api/conversations/${first}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "closed" }
  });

  const afterClose = await request(ctx.base, `/api/conversations/${second}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  assert.equal(afterClose.response.status, 200, JSON.stringify(afterClose.data));
});

test("auto assignment skips agents that already have a customer", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const now = new Date().toISOString();
  const agentId = Number(ctx.db.prepare(
    "INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at) VALUES ('auto1', '自动客服', 'x', 'agent', 1, ?, ?)"
  ).run(now, now).lastInsertRowid);
  const insert = ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, assignee_id, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?, ?)`
  );
  insert.run("tg:auto-1", "占用中", agentId, now, now);
  const pending = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES ('tg:auto-2', 'telegram', '新客户', 'open', ?, ?)`
  ).run(now, now).lastInsertRowid);

  saveSettings(ctx.db, { enabled: true, strategy: "least_active", maxActive: 1 });
  assert.equal(autoAssignConversation(ctx.db, pending, ctx.cfg), null);

  saveSettings(ctx.db, { enabled: true, strategy: "least_active", maxActive: 2 });
  const assigned = autoAssignConversation(ctx.db, pending, ctx.cfg);
  assert.equal(assigned?.id, agentId);
});

test("接待上限设为 0 表示不限制，派单和自动分配都不再拦截", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "nolimit", displayName: "不限客服", password: "nolimit-pass-1", role: "agent" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const agentId = created.data.user.id;

  const saved = await request(ctx.base, "/api/admin/assignment", {
    method: "POST",
    cookie: adminCookie,
    body: { enabled: true, strategy: "least_active", maxActive: 0 }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.assignment.maxActive, 0, "0 原样存下来，不会被夹成 1");

  const now = new Date().toISOString();
  const insert = ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?)`
  );
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    ids.push(Number(insert.run(`tg:nolimit-${i}`, `客户${i}`, now, now).lastInsertRowid));
  }

  for (const id of ids) {
    const assigned = await request(ctx.base, `/api/conversations/${id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: agentId }
    });
    assert.equal(assigned.response.status, 200, `第 ${id} 个也该派得出去：${JSON.stringify(assigned.data)}`);
  }

  const users = await request(ctx.base, "/api/users?includeInactive=1", { cookie: adminCookie });
  assert.equal(
    users.data.users.find(user => user.username === "nolimit").capacity,
    0,
    "capacity 0 让前端显示「不限」而不是「已满」"
  );

  const pending = Number(insert.run("tg:nolimit-new", "新客户", now, now).lastInsertRowid);
  const auto = autoAssignConversation(ctx.db, pending, ctx.cfg);
  assert.equal(auto?.id, agentId, "自动分配也不因为超 1 个就跳过");

  saveSettings(ctx.db, { enabled: true, strategy: "least_active", maxActive: 1 });
  const blocked = await request(ctx.base, `/api/conversations/${pending}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  assert.equal(blocked.response.status, 409, "改回 1 之后立刻恢复拦截");
});

test("暂停接待的客服不会被自动派单", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const paused = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "paused1", displayName: "请假客服", password: "paused-pass-1", role: "agent" }
  });
  assert.equal(paused.response.status, 201, JSON.stringify(paused.data));
  const pausedId = paused.data.user.id;
  const standby = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "standby1", displayName: "值班客服", password: "standby-pass-1", role: "agent" }
  });
  const standbyId = standby.data.user.id;

  const off = await request(ctx.base, `/api/users/${pausedId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { accepting: false }
  });
  assert.equal(off.response.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.user.accepting, false, "接口要回传暂停状态，前端按钮才能翻转");

  const users = await request(ctx.base, "/api/users?includeInactive=1", { cookie: adminCookie });
  assert.equal(users.data.users.find(user => user.id === pausedId).accepting, false, "列表里要能看到");

  saveSettings(ctx.db, { enabled: true, strategy: "least_active", maxActive: 5 });
  const now = new Date().toISOString();
  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES ('tg:paused-1', 'telegram', '新客户', 'open', ?, ?)`
  ).run(now, now).lastInsertRowid);

  // least_active 本来会挑 id 更小的「请假客服」，暂停后必须跳过
  const assigned = autoAssignConversation(ctx.db, conversationId, ctx.cfg);
  assert.equal(assigned?.id, standbyId, "客户要派给还在接待的人");

  const back = await request(ctx.base, `/api/users/${pausedId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { accepting: true }
  });
  assert.equal(back.data.user.accepting, true, "恢复接待后状态要回来");

  const nextId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES ('tg:paused-2', 'telegram', '又来一个', 'open', ?, ?)`
  ).run(now, now).lastInsertRowid);
  const resumed = autoAssignConversation(ctx.db, nextId, ctx.cfg);
  assert.equal(resumed?.id, pausedId, "恢复后重新进候选");
});

test("暂停接待不动手上已有的会话", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "busy1", displayName: "在聊客服", password: "busy-pass-123", role: "agent" }
  });
  const agentId = created.data.user.id;
  const now = new Date().toISOString();
  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, assignee_id, created_at, updated_at)
     VALUES ('tg:busy-1', 'telegram', '在聊的客户', 'open', ?, ?, ?)`
  ).run(agentId, now, now).lastInsertRowid);

  await request(ctx.base, `/api/users/${agentId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { accepting: false }
  });

  const row = ctx.db.prepare("SELECT assignee_id, status FROM conversations WHERE id = ?").get(conversationId);
  assert.equal(row.assignee_id, agentId, "已经接的会话不能因为暂停就被抽走");
  assert.equal(row.status, "open");
});

test("客服可以自己暂停接待，不用管理员动手", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "selftoggle", displayName: "自助客服", password: "selftoggle-pass-1", role: "agent" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const agentId = created.data.user.id;
  const agentCookie = await login(ctx.base, "selftoggle", "selftoggle-pass-1");

  const off = await request(ctx.base, "/api/me/accepting", {
    method: "POST",
    cookie: agentCookie,
    body: { accepting: false }
  });
  assert.equal(off.response.status, 200, JSON.stringify(off.data));
  assert.equal(off.data.user.accepting, false);
  assert.equal(
    ctx.db.prepare("SELECT accepting FROM users WHERE id = ?").get(agentId).accepting,
    0,
    "自己点暂停要落库"
  );

  saveSettings(ctx.db, { enabled: true, strategy: "least_active", maxActive: 5 });
  const now = new Date().toISOString();
  const conversationId = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES ('tg:self-1', 'telegram', '新客户', 'open', ?, ?)`
  ).run(now, now).lastInsertRowid);
  assert.equal(autoAssignConversation(ctx.db, conversationId, ctx.cfg), null, "暂停期间不派单");

  const on = await request(ctx.base, "/api/me/accepting", {
    method: "POST",
    cookie: agentCookie,
    body: { accepting: true }
  });
  assert.equal(on.data.user.accepting, true);
  const resumed = autoAssignConversation(ctx.db, conversationId, ctx.cfg);
  assert.equal(resumed?.id, agentId, "恢复后能接到客户");
});

test("统计员不能设置自己的接待状态", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  const created = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "viewer1", displayName: "统计员甲", password: "viewer-pass-123", role: "viewer" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const viewerCookie = await login(ctx.base, "viewer1", "viewer-pass-123");

  const res = await request(ctx.base, "/api/me/accepting", {
    method: "POST",
    cookie: viewerCookie,
    body: { accepting: false }
  });
  assert.equal(res.response.status, 403);
});

test("暂停接待会记进操作日志", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const adminCookie = await login(ctx.base, "root", "root-pass-123");
  await request(ctx.base, "/api/me/accepting", { method: "POST", cookie: adminCookie, body: { accepting: false } });
  await request(ctx.base, "/api/me/accepting", { method: "POST", cookie: adminCookie, body: { accepting: true } });
  const actions = ctx.db.prepare(
    "SELECT action FROM audit_logs ORDER BY id DESC LIMIT 2"
  ).all().map(row => row.action);
  assert.deepEqual(actions, ["user.accepting.resume", "user.accepting.pause"]);
});
