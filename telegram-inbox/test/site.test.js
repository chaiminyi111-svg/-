const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger, nowIso } = require("../src/util");
const { hashPassword } = require("../src/auth");

async function startApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-site-"));
  const config = {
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
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const logger = createLogger("error");
  const app = createApp({ db, config, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  return {
    db,
    base: `http://127.0.0.1:${server.address().port}`,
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

test("平台联系方式默认隐藏，超管保存后登录页能读到", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const before = await request(ctx.base, "/api/site/contact");
  assert.equal(before.response.status, 200);
  assert.equal(before.data.contact.visible, false, "没填内容时不显示入口");

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const saved = await request(ctx.base, "/api/admin/contact", {
    method: "PUT",
    cookie: rootCookie,
    body: { telegram: "@demo_owner", wechat: "demo_wechat", note: "整套系统按月租用", qr: "https://example.com/qr.png" }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.contact.visible, true);

  const after = await request(ctx.base, "/api/site/contact");
  assert.equal(after.data.contact.visible, true);
  assert.equal(after.data.contact.telegram, "@demo_owner");
  assert.equal(after.data.contact.wechat, "demo_wechat");
  assert.equal(after.data.contact.note, "整套系统按月租用");
  assert.equal(after.data.contact.qr, "https://example.com/qr.png");
});

test("关掉开关后公开接口不再显示入口，但内容保留", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  await request(ctx.base, "/api/admin/contact", {
    method: "PUT",
    cookie: rootCookie,
    body: { enabled: false, telegram: "@demo_owner" }
  });

  const publicView = await request(ctx.base, "/api/site/contact");
  assert.equal(publicView.data.contact.visible, false);
  assert.equal(publicView.data.contact.telegram, "@demo_owner");

  const adminView = await request(ctx.base, "/api/admin/contact", { cookie: rootCookie });
  assert.equal(adminView.data.contact.enabled, false);
  assert.equal(adminView.data.contact.telegram, "@demo_owner");
});

test("组长不能改平台联系方式", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const now = nowIso();
  const groupId = Number(
    ctx.db.prepare("INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一组', 1, '', ?, ?)")
      .run(now, now).lastInsertRowid
  );
  ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('leader1', '一组组长', ?, 'admin', 1, ?, ?, ?)`
  ).run(hashPassword("leader-pass-1"), groupId, now, now);

  const leaderCookie = await login(ctx.base, "leader1", "leader-pass-1");
  const denied = await request(ctx.base, "/api/admin/contact", {
    method: "PUT",
    cookie: leaderCookie,
    body: { telegram: "@hijack" }
  });
  assert.equal(denied.response.status, 403);

  const readDenied = await request(ctx.base, "/api/admin/contact", { cookie: leaderCookie });
  assert.equal(readDenied.response.status, 403);

  const publicView = await request(ctx.base, "/api/site/contact");
  assert.equal(publicView.data.contact.telegram, "", "组长改不动");
});
