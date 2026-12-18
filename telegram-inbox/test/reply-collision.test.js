const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

async function boot(t) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-collision-"));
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
  const now = new Date().toISOString();
  const groupId = Number(db.prepare(
    "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
  ).run("华东一组", now, now).lastInsertRowid);
  const addUser = (username, displayName, role) => Number(db.prepare(
    "INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)"
  ).run(username, displayName, hashPassword("pass-123456"), role, groupId, now, now).lastInsertRowid);
  // 华东是会话的负责人；华东二号是超管，能直接插话——撞车就是这么发生的
  const huadong = addUser("huadong", "华东", "admin");
  const huadong2 = addUser("huadong2", "华东二号", "super_admin");
  db.prepare("UPDATE groups SET leader_id = ? WHERE id = ?").run(huadong, groupId);
  const conversationId = Number(db.prepare(
    "INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, group_id, assignee_id, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run("777", "telegram", "private", "想约的客户", "open", groupId, huadong, now, now, now).lastInsertRowid);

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

  const login = async username => {
    const response = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: "pass-123456" })
    });
    return response.headers.getSetCookie()[0].split(";")[0];
  };

  const send = async (cookie, body) => {
    const response = await fetch(`${base}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };

  const addReply = (senderId, senderName, body, minutesAgo = 0) => {
    const createdAt = new Date(Date.now() - minutesAgo * 60000).toISOString();
    db.prepare(
      "INSERT INTO messages (conversation_id, direction, sender_id, sender_name, body, created_at) VALUES (?, 'out', ?, ?, ?, ?)"
    ).run(conversationId, senderId, senderName, body, createdAt);
  };

  return { db, base, conversationId, huadong, huadong2, login, send, addReply };
}

test("撞车拦截：别人 30 秒内刚回过，先让确认一句", async t => {
  const ctx = await boot(t);
  const cookie = await ctx.login("huadong2");
  ctx.addReply(ctx.huadong, "华东", "亲爱的，我在的，地址发你了");

  const blocked = await ctx.send(cookie, { text: "在的，加我微信" });
  assert.equal(blocked.status, 409, "别人刚回过就该拦一下");
  assert.equal(blocked.body.conflict.senderName, "华东");
  assert.equal(blocked.body.conflict.preview, "亲爱的，我在的，地址发你了");
  assert.match(blocked.body.error, /华东 \d+ 秒前刚回过这条/);

  const confirmed = await ctx.send(cookie, { text: "在的，加我微信", confirmDuplicate: true });
  assert.notEqual(confirmed.status, 409, "确认过了就别再拦（这个环境没配渠道，会是 503，但已经放过去了）");
});

test("撞车拦截：自己发的、AI 发的、超过 30 秒的都不拦", async t => {
  const ctx = await boot(t);
  const cookie = await ctx.login("huadong2");

  ctx.addReply(ctx.huadong2, "华东二号", "我自己刚发的", 0);
  assert.notEqual((await ctx.send(cookie, { text: "a" })).status, 409, "自己连发两条不该被自己拦");

  ctx.db.prepare("DELETE FROM messages").run();
  ctx.db.prepare(
    "INSERT INTO messages (conversation_id, direction, sender_id, sender_name, body, created_at) VALUES (?, 'out', NULL, 'AI 助手', ?, ?)"
  ).run(ctx.conversationId, "AI 自动回了一条", new Date().toISOString());
  assert.notEqual((await ctx.send(cookie, { text: "b" })).status, 409, "AI 自动回复不该拦人");

  ctx.db.prepare("DELETE FROM messages").run();
  ctx.addReply(ctx.huadong, "华东", "一分钟前的回复", 1);
  assert.notEqual((await ctx.send(cookie, { text: "c" })).status, 409, "超过 30 秒就不算撞车");

  const source = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.match(source, /RECENT_REPLY_WINDOW_MS = 30 \* 1000/, "撞车窗口是 30 秒");
});

test("撞车拦截：附件（图文一起发）也一样要确认", async t => {
  const ctx = await boot(t);
  const cookie = await ctx.login("huadong2");
  ctx.addReply(ctx.huadong, "华东", "亲爱的，报价单发你了");

  const post = (headers = {}) => fetch(`${ctx.base}/api/conversations/${ctx.conversationId}/media`, {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent("报价单.png"),
      "x-file-type": "image/png",
      "x-caption": encodeURIComponent("这是报价单"),
      ...headers
    },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });

  const blocked = await post();
  assert.equal(blocked.status, 409, "别人刚回过，附件也得先确认");
  const body = await blocked.json();
  assert.equal(body.conflict.senderName, "华东");
  assert.equal(body.conflict.preview, "亲爱的，报价单发你了");

  const confirmed = await post({ "x-confirm-duplicate": "1" });
  assert.notEqual(confirmed.status, 409, "确认过了就放过去（这个环境没配渠道，会是 503）");
});

test("撞车拦截：前端会弹确认，确认后带 confirmDuplicate 重发", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /async function sendMessage\(options = \{\}\)/, "发送要能带参数");
  assert.match(app, /body: \{ text, targetLanguage, confirmDuplicate \}/, "重发要带上确认标记");
  assert.match(app, /error\?\.status === 409 && error\.data\?\.conflict/, "409 要走确认流程");
  assert.match(app, /await sendMessage\(\{ confirmDuplicate: true \}\)/, "确认后自动重发");
  assert.match(app, /input\.value = text;/, "被拦下时要把打的字放回输入框，别让人白打");
  assert.match(app, /刚回了这条，你正在写的内容可能重复了/, "同事抢答时也要提醒一声");

  // 附件/图文一起发这条路也得走确认
  assert.match(app, /async function uploadAttachment\(file, captionOverride, options = \{\}\)/);
  assert.match(app, /"x-confirm-duplicate": confirmDuplicate \? "1" : "0"/, "上传要带确认标记");
  assert.match(app, /response\.status === 409 && !confirmDuplicate/, "409 也要问一句");
  assert.match(app, /return uploadAttachment\(file, captionOverride, \{ confirmDuplicate: true \}\)/, "确认后重发");
});
