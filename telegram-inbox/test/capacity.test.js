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

  const bulk = await request(ctx.base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: [second], assigneeId: agentId }
  });
  assert.equal(bulk.response.status, 409);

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
