const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { saveSettings } = require("../src/assignment");
const { createLogger } = require("../src/util");

function apiRequest(base, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (options.cookie) headers.cookie = options.cookie;
  return fetch(base + pathname, { method: options.method || "GET", headers, body }).then(async response => {
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { response, data };
  });
}

async function login(base, username, password) {
  const { response, data } = await apiRequest(base, "/api/auth/login", {
    method: "POST",
    body: { username, password }
  });
  return { response, data, cookie: response.headers.getSetCookie()[0]?.split(";")[0] || "" };
}

test("admin can bulk dispatch conversations across accounts", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-dispatch-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const app = createApp({ db, config, logger: createLogger("error") });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const adminCookie = (await login(base, "admin", "admin-pass-123")).cookie;
  const agentCreated = await apiRequest(base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "agent1", displayName: "客服一", password: "agent-pass-1", role: "agent" }
  });
  assert.equal(agentCreated.response.status, 201, JSON.stringify(agentCreated.data));
  const agentId = agentCreated.data.user.id;
  const agentCookie = (await login(base, "agent1", "agent-pass-1")).cookie;

  const now = new Date().toISOString();
  const insertConversation = db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?)`
  );
  const ids = [
    Number(insertConversation.run("tg:dispatch-1", "客户一", now, now).lastInsertRowid),
    Number(insertConversation.run("tg:dispatch-2", "客户二", now, now).lastInsertRowid),
    Number(insertConversation.run("tg:dispatch-3", "客户三", now, now).lastInsertRowid)
  ];

  saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 5 });
  const assigned = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: [ids[0], ids[1]], assigneeId: agentId }
  });
  assert.equal(assigned.response.status, 200, JSON.stringify(assigned.data));
  assert.equal(assigned.data.updated, 2);
  const rows = db
    .prepare("SELECT id, assignee_id, assigned_at FROM conversations ORDER BY id")
    .all();
  assert.equal(rows[0].assignee_id, agentId);
  assert.equal(rows[1].assignee_id, agentId);
  assert.ok(rows[0].assigned_at);
  assert.equal(rows[2].assignee_id, null);

  const cleared = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: [ids[0]], assigneeId: null }
  });
  assert.equal(cleared.response.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.updated, 1);
  const clearedRow = db.prepare("SELECT assignee_id, assigned_at FROM conversations WHERE id = ?").get(ids[0]);
  assert.equal(clearedRow.assignee_id, null);
  assert.equal(clearedRow.assigned_at, null);

  const forbidden = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: agentCookie,
    body: { ids: [ids[2]], assigneeId: agentId }
  });
  assert.equal(forbidden.response.status, 403);

  const empty = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: [] }
  });
  assert.equal(empty.response.status, 400);

  const badAssignee = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: [ids[2]], assigneeId: 99999 }
  });
  assert.equal(badAssignee.response.status, 400);

  const tooMany = await apiRequest(base, "/api/admin/conversations/bulk-assign", {
    method: "POST",
    cookie: adminCookie,
    body: { ids: Array.from({ length: 201 }, (_, index) => index + 1) }
  });
  assert.equal(tooMany.response.status, 400);

  const auditRow = db
    .prepare("SELECT action, target_id FROM audit_logs WHERE action = 'conversation.bulk_assigned' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(auditRow.target_id, String(ids[0]));
});
