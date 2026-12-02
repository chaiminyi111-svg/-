const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { getLeadStats } = require("../src/store");

function createConfig(tempDir) {
  return {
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
}

test("leads are recorded per conversation and duplicates are detected by number", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-leads-test-"));
  const config = createConfig(tempDir);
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

  const now = new Date().toISOString();
  const insertConversation = db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, username, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'open', ?, ?)`
  );
  insertConversation.run("tg:100", "telegram", "客户甲", "@dup_user", now, now);
  insertConversation.run("tg:101", "telegram", "客户甲（第二个号）", "@dup_user", now, now);
  insertConversation.run("tg:102", "telegram", "客户乙", "@fresh_user", now, now);
  insertConversation.run("wa:8613800000000", "whatsapp_web", "客户丙", "", now, now);

  const rows = db.prepare("SELECT id, number, status, duplicate_of FROM leads ORDER BY id").all();
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(row => row.status), ["valid", "duplicate", "valid", "valid"]);
  assert.equal(rows[1].duplicate_of, rows[0].id);
  assert.equal(rows[3].number, "wa:8613800000000");

  const stats = getLeadStats(db, 1);
  assert.equal(stats.total, 4);
  assert.equal(stats.duplicate, 1);
  assert.equal(stats.valid, 3);

  const login = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" })
  });
  const cookie = login.headers.getSetCookie()[0]?.split(";")[0] || "";
  const response = await fetch(base + "/api/stats/leads?days=1", { headers: { cookie } });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.leads.total, 4);
  assert.equal(data.leads.duplicate, 1);
  assert.equal(data.leads.valid, 3);
});

test("lead migration backfills conversations created before the trigger existed", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-leads-backfill-"));
  const config = createConfig(tempDir);
  const db = openDatabase(config.dbPath);
  try {
    const now = new Date().toISOString();
    db.exec("DROP TRIGGER IF EXISTS conversations_record_lead");
    db.exec("DELETE FROM leads");
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, username, status, created_at, updated_at)
       VALUES ('tg:200', 'telegram', '老客户', '@old_user', 'open', ?, ?)`
    ).run(now, now);
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, username, status, created_at, updated_at)
       VALUES ('tg:201', 'telegram', '老客户重复', '@old_user', 'open', ?, ?)`
    ).run(now, now);
    db.close();

    const reopened = openDatabase(config.dbPath);
    const rows = reopened.prepare("SELECT number, status FROM leads ORDER BY id").all();
    assert.deepEqual(rows.map(row => row.status), ["valid", "duplicate"]);
    assert.equal(rows[0].number, "@old_user");
    reopened.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
