const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

test("未读会话永远排在已读前面，哪怕消息更老", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-unread-"));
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
  const at = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const add = (title, minutes, unread) => db.prepare(
    "INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, unread_count, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(title, "telegram", "private", title, "open", unread, at(minutes), at(minutes), at(minutes));

  add("最新的已读", 1, 0);
  add("很老的未读", 180, 2);
  add("次新的已读", 5, 0);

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

  const login = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" })
  });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  const list = await (await fetch(base + "/api/conversations", { headers: { cookie } })).json();
  assert.equal(list.items[0].title, "很老的未读", "未读排最前，跟消息时间无关");
  assert.deepEqual(list.items.slice(1).map(item => item.title), ["最新的已读", "次新的已读"], "已读的仍然按时间倒序");
});

test("前端把未读单独分成最上面一段，各分支都接上", () => {
  const publicDir = path.join(__dirname, "..", "public");
  const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

  assert.match(app, /function splitUnreadFirst\(/, "要有「未读优先」的拆分");
  assert.match(app, /function unreadSectionNodes\(/, "要有未读分组头部");
  assert.match(app, /key: UNREAD_SECTION_KEY, name: "未读"/);
  assert.equal(
    (app.match(/const nodes = \[\.\.\.unreadNodes\];/g) || []).length,
    3,
    "超管分组、按日分组、按组分组三条路径都要把未读段放最前"
  );
  assert.match(app, /syncChildren\(list, \[\.\.\.unreadNodes, \.\.\.itemNodes\(rest\)\]\)/, "不分组的路径也要带上未读段");
  assert.match(app, /quickFilter\(\) !== "unread"/, "已经在「未读」筛选里就不要再套一层分组");
  assert.match(app, /const rest = pinUnread \? split\.rest : items;/, "筛选未读时其余项就是全部项");
  assert.match(css, /\.conversation-day\[data-unread-section\]/, "未读段要有明显样式");
});
