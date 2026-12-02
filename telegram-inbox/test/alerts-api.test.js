const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

async function login(base, username, password) {
  const response = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie()[0].split(";")[0];
}

test("alerts API is reachable for logged-in users", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-alerts-api-"));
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
    maxMessageLength: 4096,
    logLevel: "error"
  };
  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const broadcaster = createBroadcaster(logger);
  const app = createApp({ db, config, broadcaster, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const anonymous = await fetch(base + "/api/alerts");
  assert.equal(anonymous.status, 401);

  app.locals.ops = {
    currentAlerts: () => [{ key: "account:7", message: "飞机号A 掉线", since: new Date().toISOString() }],
    sendTest: async () => ({ sent: true })
  };

  const cookie = await login(base, "admin", "admin-pass-123");
  const authorized = await fetch(base + "/api/alerts", { headers: { cookie } });
  assert.equal(authorized.status, 200);
  const data = await authorized.json();
  assert.equal(data.alerts.length, 1);
  assert.equal(data.alerts[0].key, "account:7");
});
