const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

function fakeResponse() {
  return {
    chunks: [],
    write(chunk) {
      this.chunks.push(String(chunk));
      return true;
    },
    end() {}
  };
}

test("在线名单按人去重，超管自己也在里面", () => {
  const broadcaster = createBroadcaster(createLogger("error"));
  try {
    const root = fakeResponse();
    const rootSecondTab = fakeResponse();
    const agent = fakeResponse();
    broadcaster.add(root, { id: 1, username: "root", displayName: "管理员", role: "super_admin" });
    broadcaster.add(rootSecondTab, { id: 1, username: "root", displayName: "管理员", role: "super_admin" });
    broadcaster.add(agent, { id: 21, username: "huadong", displayName: "华东", role: "admin" });

    const online = broadcaster.onlineUsers();
    assert.equal(online.length, 2, "同一个人开两个标签页只算一次");
    assert.deepEqual(online.map(user => user.id).sort((a, b) => a - b), [1, 21]);
    assert.equal(online.find(user => user.id === 1).role, "super_admin");

    broadcaster.broadcastAll({ type: "presence", count: 2 });
    assert.ok(root.chunks.some(chunk => chunk.includes('"type":"presence"')));
    assert.ok(agent.chunks.some(chunk => chunk.includes('"count":2')), "客服也要收到在线人数");
  } finally {
    broadcaster.close();
  }
});

test("/api/presence 统计在线人数，连着页面的人算一个", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-presence-"));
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
  const controller = new AbortController();

  t.after(async () => {
    controller.abort();
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  assert.equal((await fetch(base + "/api/presence")).status, 401, "没登录不给看");

  const loginResponse = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" })
  });
  const cookie = loginResponse.headers.getSetCookie()[0].split(";")[0];

  const idle = await (await fetch(base + "/api/presence", { headers: { cookie } })).json();
  assert.deepEqual(idle, { count: 0, users: [], paused: [], pausedCount: 0 }, "没开收件箱页面就不算在线");

  const stream = await fetch(base + "/api/events", { headers: { cookie }, signal: controller.signal });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  await reader.read();

  const online = await (await fetch(base + "/api/presence", { headers: { cookie } })).json();
  assert.equal(online.count, 1, "超管自己开着页面也要算一个");
  assert.equal(online.users[0].displayName, "管理员");
  assert.equal(online.users[0].role, "super_admin");

  // 暂停接待的人不算在线，单独列出来；恢复后回到在线名单
  const pausedResponse = await fetch(base + "/api/me/accepting", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ accepting: false })
  });
  assert.equal(pausedResponse.status, 200);

  const pausedPayload = await (await fetch(base + "/api/presence", { headers: { cookie } })).json();
  assert.equal(pausedPayload.count, 0, "暂停接待后不算在线");
  assert.deepEqual(pausedPayload.users, [], "在线名单里不能有他");
  assert.equal(pausedPayload.pausedCount, 1, "暂停的人单独统计");
  assert.equal(pausedPayload.paused[0].displayName, "管理员");

  await fetch(base + "/api/me/accepting", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ accepting: true })
  });
  const resumed = await (await fetch(base + "/api/presence", { headers: { cookie } })).json();
  assert.equal(resumed.count, 1, "恢复接待后回到在线名单");
  assert.equal(resumed.pausedCount, 0);
});

test("顶栏在线数把暂停接待的人单列，不再算进在线", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /const paused = Array\.isArray\(payload\?\.paused\)/);
  assert.match(app, /pausedEl\.textContent = paused\.length \? `· 暂停 \$\{paused\.length\}`/);
  assert.match(app, /暂停接待 \$\{paused\.length\} 人/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8"), /id="onlineChipPaused"/);
});
