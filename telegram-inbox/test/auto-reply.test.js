const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createAutoReplyService, DEFAULT_TEXT, MAX_TEXT_LENGTH } = require("../src/auto-reply");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

const logger = createLogger("error");

function startService(t, options = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-autoreply-"));
  const db = openDatabase(path.join(tempDir, "test.db"));
  const config = { root: path.resolve(__dirname, ".."), dataDir: tempDir, adminUsername: "admin", adminPassword: "admin-pass-123" };
  bootstrapAdmin(db, config);
  const broadcaster = createBroadcaster(logger);
  const sent = [];
  const sendReply = async (conversation, text, user, opts) => {
    sent.push({ conversationId: conversation.id, text, user, opts });
    // 模拟真实发送：会顺手把首响时间写上、把最后一条算成我方，自动回复这两样都要改回去
    db.prepare(
      `UPDATE conversations
       SET first_response_at = COALESCE(first_response_at, ?), last_message_direction = 'out'
       WHERE id = ?`
    ).run(new Date().toISOString(), conversation.id);
    return { message: { id: sent.length, body: text } };
  };
  const autoReply = createAutoReplyService({
    db,
    config,
    logger,
    broadcaster,
    sendReply,
    ai: options.ai || { handles: () => false }
  });
  const close = () => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  };
  t.after(close);
  return { db, broadcaster, sent, autoReply, config, logger, close };
}

function makeConversation(db, overrides = {}) {
  const now = new Date().toISOString();
  const row = {
    chatId: `chat-${Math.random().toString(36).slice(2, 8)}`,
    channel: "telegram",
    title: "María",
    status: "open",
    chatType: "private",
    createdAt: now
  };
  Object.assign(row, overrides);
  const id = Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, chat_type, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(row.chatId, row.channel, row.title, row.status, row.chatType, row.createdAt, row.createdAt).lastInsertRowid);
  return db.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
}

function makeUser(db, overrides = {}) {
  const now = new Date().toISOString();
  const row = { username: `agent${Math.random().toString(36).slice(2, 7)}`, role: "agent", active: 1, accepting: 1 };
  Object.assign(row, overrides);
  const id = Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, accepting, created_at, updated_at)
     VALUES (?, ?, 'x', ?, ?, ?, ?, ?)`
  ).run(row.username, row.displayName || row.username, row.role, row.active, row.accepting, now, now).lastInsertRowid);
  return { id, ...row };
}

function makeMessage(db, conversationId, overrides = {}) {
  const now = new Date().toISOString();
  const row = { direction: "in", body: "Hola", createdAt: now, meta: null };
  Object.assign(row, overrides);
  const id = Number(db.prepare(
    `INSERT INTO messages (conversation_id, direction, sender_name, body, message_type, meta_json, created_at)
     VALUES (?, ?, 'María', ?, 'text', ?, ?)`
  ).run(conversationId, row.direction, row.body, row.meta ? JSON.stringify(row.meta) : null, row.createdAt).lastInsertRowid);
  return { id, direction: row.direction, body: row.body, createdAt: row.createdAt, meta: row.meta };
}

test("默认是关的，没配内容时什么都不发", async t => {
  const ctx = startService(t);
  const conversation = makeConversation(ctx.db);
  const message = makeMessage(ctx.db, conversation.id);

  assert.equal(ctx.autoReply.status().enabled, false);
  assert.equal(ctx.autoReply.status().text, DEFAULT_TEXT, "默认内容要能直接用");
  const result = ctx.autoReply.handleInbound({ conversation, message });
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /关闭/);
  assert.equal(ctx.sent.length, 0);
});

test("没有客服在线时，客户来消息自动回一句，内容里的 {name} 换成客户名", async t => {
  const ctx = startService(t);
  ctx.autoReply.save({ enabled: true, text: "Hi {name}，客服不在线，稍后回复你", trigger: "offline", cooldownMinutes: 60 });
  const conversation = makeConversation(ctx.db, { title: "María" });
  const message = makeMessage(ctx.db, conversation.id);

  const result = await ctx.autoReply.handleInbound({ conversation, message });
  assert.equal(result.status, "sent");
  assert.equal(ctx.sent.length, 1);
  assert.equal(ctx.sent[0].text, "Hi María，客服不在线，稍后回复你");
  assert.equal(ctx.sent[0].user.displayName, "自动回复");
  assert.equal(ctx.sent[0].opts.meta.autoReply, true);
  assert.equal(ctx.sent[0].opts.meta.trigger, "offline");
  assert.equal(ctx.sent[0].opts.meta.sourceMessageId, message.id);

  const after = ctx.db.prepare("SELECT auto_replied_at, first_response_at, last_message_direction FROM conversations WHERE id = ?").get(conversation.id);
  assert.ok(after.auto_replied_at, "要记下这次自动回复的时间，用来算冷却");
  assert.equal(after.first_response_at, null, "自动回复不能算客服首响");
  assert.equal(after.last_message_direction, "in", "会话要留在「未回复」里，客服回来才看得到");
});

test("有客服在线就不自动回；切换成「每条都回」才回", async t => {
  const ctx = startService(t);
  const agent = makeUser(ctx.db, { username: "huadong", displayName: "华东", role: "agent" });
  ctx.broadcaster.add({ write() { return true; }, end() {} }, { id: agent.id, role: "agent" });
  assert.equal(ctx.autoReply.onlineStaffCount(), 1);

  ctx.autoReply.save({ enabled: true, text: "稍等", trigger: "offline" });
  const conversation = makeConversation(ctx.db);
  const message = makeMessage(ctx.db, conversation.id);
  const skipped = await ctx.autoReply.handleInbound({ conversation, message });
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.reason, /有客服在线/);
  assert.equal(ctx.sent.length, 0);

  ctx.autoReply.save({ trigger: "always" });
  const sent = await ctx.autoReply.handleInbound({ conversation, message });
  assert.equal(sent.status, "sent");
  assert.equal(ctx.sent.length, 1);
});

test("同一个客户在冷却期内只回一次，过了冷却才再回", async t => {
  const ctx = startService(t);
  ctx.autoReply.save({ enabled: true, text: "稍等", trigger: "always", cooldownMinutes: 30 });
  const conversation = makeConversation(ctx.db);

  const first = await ctx.autoReply.handleInbound({ conversation, message: makeMessage(ctx.db, conversation.id) });
  assert.equal(first.status, "sent");

  const fresh = ctx.db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversation.id);
  const second = await ctx.autoReply.handleInbound({ conversation: fresh, message: makeMessage(ctx.db, conversation.id) });
  assert.equal(second.status, "skipped");
  assert.match(second.reason, /冷却/);
  assert.equal(ctx.sent.length, 1);

  ctx.db.prepare("UPDATE conversations SET auto_replied_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 31 * 60 * 1000).toISOString(), conversation.id);
  const older = ctx.db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversation.id);
  const third = await ctx.autoReply.handleInbound({ conversation: older, message: makeMessage(ctx.db, conversation.id) });
  assert.equal(third.status, "sent");
  assert.equal(ctx.sent.length, 2);
});

test("历史补录、群聊、已关闭的会话都不自动回", async t => {
  const ctx = startService(t);
  ctx.autoReply.save({ enabled: true, text: "稍等", trigger: "always", cooldownMinutes: 0 });

  const conversation = makeConversation(ctx.db);
  const history = makeMessage(ctx.db, conversation.id, { meta: { history: true } });
  assert.match((await ctx.autoReply.handleInbound({ conversation, message: history })).reason, /历史补录/);

  const old = makeMessage(ctx.db, conversation.id, {
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  });
  assert.match((await ctx.autoReply.handleInbound({ conversation, message: old })).reason, /历史补录/);

  const group = makeConversation(ctx.db, { chatType: "group" });
  assert.match((await ctx.autoReply.handleInbound({
    conversation: group,
    message: makeMessage(ctx.db, group.id)
  })).reason, /群聊/);

  const closed = makeConversation(ctx.db, { status: "closed" });
  assert.match((await ctx.autoReply.handleInbound({
    conversation: closed,
    message: makeMessage(ctx.db, closed.id)
  })).reason, /关闭/);

  const outgoing = makeMessage(ctx.db, conversation.id, { direction: "out" });
  assert.match((await ctx.autoReply.handleInbound({ conversation, message: outgoing })).reason, /不是客户新消息/);

  assert.equal(ctx.sent.length, 0, "一条都不该发出去");
});

test("AI 接管这个会话时，普通自动回复不抢话", async t => {
  const ctx = startService(t, { ai: { handles: () => true } });
  ctx.autoReply.save({ enabled: true, text: "稍等", trigger: "always" });
  const conversation = makeConversation(ctx.db);
  const result = await ctx.autoReply.handleInbound({ conversation, message: makeMessage(ctx.db, conversation.id) });
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /AI/);
  assert.equal(ctx.sent.length, 0);
});

test("保存时的校验：开启必须有内容、触发条件合法、冷却范围、长度上限", async t => {
  const ctx = startService(t);
  assert.throws(() => ctx.autoReply.save({ enabled: true, text: "   " }), /回复内容/);
  assert.throws(() => ctx.autoReply.save({ enabled: false, trigger: "sometimes" }), /触发条件/);
  assert.throws(() => ctx.autoReply.save({ cooldownMinutes: -5 }), /冷却时间/);
  assert.throws(() => ctx.autoReply.save({ cooldownMinutes: 5000 }), /冷却时间/);
  assert.throws(() => ctx.autoReply.save({ text: "x".repeat(MAX_TEXT_LENGTH + 1) }), /不能超过/);

  const saved = ctx.autoReply.save({ enabled: true, text: "在的，稍等", trigger: "after_hours", cooldownMinutes: 120 });
  assert.equal(saved.enabled, true);
  assert.equal(saved.trigger, "after_hours");
  assert.equal(saved.cooldownMinutes, 120);
  assert.ok(saved.triggers.some(item => item.code === "offline"), "前端要能拿到触发条件列表");

  // 存到库里，重启后还在
  const reopened = createAutoReplyService({ db: ctx.db, config: ctx.config, logger, sendReply: async () => ({}), ai: { handles: () => false } });
  assert.equal(reopened.status().text, "在的，稍等");
  assert.equal(reopened.status().trigger, "after_hours");
  assert.equal(reopened.status().enabled, true);
});

test("自动回复接口：只有管理员能读写，内容为空不能开启", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-autoreply-api-"));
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
  const autoReply = createAutoReplyService({
    db,
    config,
    logger,
    broadcaster: createBroadcaster(logger),
    sendReply: async () => ({}),
    ai: { handles: () => false }
  });
  const app = createApp({ db, config, logger, autoReply });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const request = (pathname, options = {}) => {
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
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      return { response, data };
    });
  };

  const anonymous = await request("/api/admin/auto-reply");
  assert.equal(anonymous.response.status, 401);

  const login = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: "admin-pass-123" }
  });
  const cookie = login.response.headers.getSetCookie()[0].split(";")[0];

  const initial = await request("/api/admin/auto-reply", { cookie });
  assert.equal(initial.response.status, 200);
  assert.equal(initial.data.autoReply.enabled, false);

  const invalid = await request("/api/admin/auto-reply", {
    method: "POST",
    cookie,
    body: { enabled: true, text: "" }
  });
  assert.equal(invalid.response.status, 400);
  assert.match(invalid.data.error, /回复内容/);

  const saved = await request("/api/admin/auto-reply", {
    method: "POST",
    cookie,
    body: { enabled: true, text: "客服不在线，稍后回复您", trigger: "offline", cooldownMinutes: 90 }
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.data.autoReply.enabled, true);
  assert.equal(saved.data.autoReply.text, "客服不在线，稍后回复您");
  assert.equal(saved.data.autoReply.cooldownMinutes, 90);

  const reloaded = await request("/api/admin/auto-reply", { cookie });
  assert.equal(reloaded.data.autoReply.enabled, true, "保存后要能读回来");
});

test("自动回复的编辑搬到「快捷回复」面板里，超管才能改内容", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const html = read("public/index.html");
  // 表单在快捷回复弹窗里，不在渠道设置里了
  const cannedStart = html.indexOf('<div id="cannedModal"');
  const cannedEnd = html.indexOf('<div id="channelsModal"');
  const canned = html.slice(cannedStart, cannedEnd);
  assert.ok(cannedStart > 0 && cannedEnd > cannedStart);
  assert.match(canned, /class="canned-autoreply"/, "快捷回复面板里要有自动回复那一块");
  for (const id of ["autoReplyForm", "autoReplyEnabled", "autoReplyTrigger", "autoReplyText", "autoReplyCooldown", "autoReplySaveBtn", "autoReplyStatusText", "autoReplyFollowPresence", "autoReplyQuickBtn"]) {
    assert.match(canned, new RegExp(`id="${id}"`), `快捷回复面板里缺少 ${id}`);
  }
  // 渠道设置里只留一个指路按钮，别再重复一份表单
  const channels = html.slice(cannedEnd, html.indexOf('<div id="adminModal"'));
  assert.match(channels, /id="autoReplyOpenCannedBtn"/, "渠道设置里要能跳过去");
  assert.doesNotMatch(channels, /id="autoReplyForm"/, "渠道设置里不该再有一份表单");
  for (const id of ["autoReplyForm", "autoReplyEnabled", "autoReplyTrigger", "autoReplyText", "autoReplyCooldown", "autoReplySaveBtn", "autoReplyStatusText"]) {
    assert.ok(html.includes(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(html, /没有客服在线时/, "触发条件要能选「没有客服在线时」");

  const app = read("public/app.js");
  assert.match(app, /isSuperAdminUser\(\)/, "编辑权限要按超管判断");
  assert.match(app, /\$\("#autoReplyForm"\)\.addEventListener\("submit", saveAutoReplySettings\)/);
  assert.match(app, /api\("\/api\/admin\/auto-reply"/);
  assert.match(app, /function renderAutoReplySettings\(\)/);
  assert.match(app, /renderAiSettings\(\);\n  renderAutoReplySettings\(\);/, "渠道配置打开时要渲染自动回复");
});

test("顶栏和各面板头部都有自动回复快捷开关，点一下就开关", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const html = read("public/index.html");
  const toggles = html.match(/data-auto-reply-toggle/g) || [];
  assert.ok(toggles.length >= 8, `快捷开关太少：${toggles.length}`);
  // 顶栏那个要在 header 里，管理员一进页面就能看见
  const topbar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf("</header>"));
  assert.match(topbar, /data-auto-reply-toggle/, "顶栏缺少自动回复开关");
  for (const title of ["团队与客服", "统计看板", "管理员渠道设置", "我的 AI 助手", "上号 · 账号池", "分组与管理员", "管理员控制台"]) {
    const start = html.indexOf(title);
    assert.ok(start > 0, `找不到面板 ${title}`);
    const head = html.slice(start, html.indexOf("</header>", start));
    assert.match(head, /data-auto-reply-toggle/, `${title} 头部缺少自动回复开关`);
  }

  const app = read("public/app.js");
  assert.match(app, /async function loadAutoReplyState\(\)/);
  assert.match(app, /function renderAutoReplyToggles\(\)/);
  assert.match(app, /async function toggleAutoReplyQuick\(\)/);
  assert.match(app, /\$\$\("\[data-auto-reply-toggle\]"\)\) \{\n    button\.addEventListener\("click", toggleAutoReplyQuick\)/);
  assert.match(app, /api\("\/api\/auto-reply\/switch", \{ method: "POST", body: \{ state: next \? "on" : "off" \} \}\)/, "开关只改开关状态，不该动内容和冷却");
  assert.match(app, /loadAutoReplyState\(\);\n  if \(!state\.accountStatusTimer\)/, "进收件箱要读一次开关状态");

  const css = read("public/style.css");
  assert.match(css, /\.auto-reply-switch\.on/, "开启状态要有明显样式");
});

test("自动回复的气泡带「自动回复」标签，客服回来能分清是谁发的", () => {
  const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const app = read("public/app.js");
  assert.match(app, /const autoReply = out && Boolean\(message\.meta\?\.autoReply\)/);
  assert.match(app, /tag\.className = "message-sender auto-reply-tag";/);
  assert.match(app, /tag\.textContent = "自动回复";/);

  const css = read("public/style.css");
  assert.match(css, /\.message-row\.out\.auto-reply \.bubble \{/);
  assert.match(css, /border: 1px dashed/, "自动回复气泡要跟客服自己的气泡长得不一样");
});

test("没人在线自动开、有人上线自动关；员工手动开关会被在线变化清回自动", async t => {
  const ctx = startService(t);
  ctx.autoReply.save({ enabled: true, text: "客服不在，稍等", trigger: "offline", followPresence: true });

  // 0 人在线：自动开
  assert.equal(ctx.autoReply.status().active, true);
  assert.equal(ctx.autoReply.status().source, "presence");
  assert.match(ctx.autoReply.status().reason, /没有客服在线/);

  const conversation = makeConversation(ctx.db);
  const message = makeMessage(ctx.db, conversation.id);
  const first = await ctx.autoReply.handleInbound({ conversation, message });
  assert.equal(first.status, "sent", "没人在线时客户来消息要自动回");

  // 有人上线：自动关，手动开关清回 auto
  const agent = makeUser(ctx.db, { username: "kefu9", displayName: "客服九", role: "agent" });
  const connection = { write() { return true; }, end() {} };
  ctx.broadcaster.add(connection, { id: agent.id, role: "agent", displayName: "客服九" });
  const up = ctx.autoReply.handlePresenceChange();
  assert.equal(up.changed, false, "第一次只知道基线，不算变化");
  assert.equal(ctx.autoReply.status().active, false);
  assert.match(ctx.autoReply.status().reason, /有客服在线（1 人）/);
  const second = await ctx.autoReply.handleInbound({
    conversation,
    message: makeMessage(ctx.db, conversation.id)
  });
  assert.equal(second.status, "skipped");
  assert.match(second.reason, /客服在线/);

  // 员工人不在座位，自己手动打开：就算有人在线也照发
  const switched = ctx.autoReply.setStaffSwitch("on", { displayName: "客服九" });
  assert.equal(switched.active, true);
  assert.equal(switched.source, "staff");
  assert.match(switched.reason, /客服九手动开启/);
  const third = await ctx.autoReply.handleInbound({
    conversation,
    message: makeMessage(ctx.db, conversation.id)
  });
  assert.equal(third.status, "sent", "员工手动开的，在线也不拦");

  // 有人下线回到 0 人：手动开关清掉，回到跟随在线状态
  ctx.broadcaster.remove(connection);
  const down = ctx.autoReply.handlePresenceChange();
  assert.equal(down.changed, true);
  assert.equal(ctx.autoReply.status().staffSwitch, "auto");
  assert.equal(ctx.autoReply.status().active, true);
  assert.equal(ctx.autoReply.status().source, "presence");
});

test("员工开关：没设内容不能开；状态只能是 on/off/auto", async t => {
  const ctx = startService(t);
  ctx.autoReply.save({ enabled: false, text: "", trigger: "offline" });
  assert.throws(() => ctx.autoReply.setStaffSwitch("on", { displayName: "客服一" }), /内容/);
  assert.throws(() => ctx.autoReply.setStaffSwitch("maybe", { displayName: "客服一" }), /开关状态/);
  ctx.autoReply.save({ text: "稍等" });
  const on = ctx.autoReply.setStaffSwitch("on", { displayName: "客服一" });
  assert.equal(on.staffSwitch, "on");
  assert.equal(on.staffSwitchBy, "客服一");
  const auto = ctx.autoReply.setStaffSwitch("auto", { displayName: "客服一" });
  assert.equal(auto.staffSwitch, "auto");
  assert.equal(auto.staffSwitchBy, "");
});

test("自动回复权限：超管改内容，客服只能开关，统计员都看不到", async t => {
  const { hashPassword } = require("../src/auth");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-autoreply-perm-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "老板",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const now = new Date().toISOString();
  const addUser = (username, role) => Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, accepting, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 1, ?, ?)`
  ).run(username, username, hashPassword("staff-pass-123"), role, now, now).lastInsertRowid);
  addUser("kefu1", "agent");
  addUser("viewer1", "viewer");

  const autoReply = createAutoReplyService({
    db,
    config,
    logger,
    broadcaster: createBroadcaster(logger),
    sendReply: async () => ({}),
    ai: { handles: () => false }
  });
  const app = createApp({ db, config, logger, autoReply });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const request = (pathname, options = {}) => {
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
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      return { response, data };
    });
  };
  const loginAs = async (username, password) => {
    const result = await request("/api/auth/login", { method: "POST", body: { username, password } });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    return result.response.headers.getSetCookie()[0].split(";")[0];
  };

  const bossCookie = await loginAs("admin", "admin-pass-123");
  const staffCookie = await loginAs("kefu1", "staff-pass-123");
  const viewerCookie = await loginAs("viewer1", "staff-pass-123");

  // 超管写内容和总开关
  const saved = await request("/api/admin/auto-reply", {
    method: "POST",
    cookie: bossCookie,
    body: { enabled: true, text: "客服不在线，稍后回复您", trigger: "offline", followPresence: true }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.autoReply.followPresence, true);
  assert.equal(saved.data.autoReply.active, true, "没人在线时自动开着");

  // 客服改不了内容
  const staffEdit = await request("/api/admin/auto-reply", {
    method: "POST",
    cookie: staffCookie,
    body: { text: "我自己写的" }
  });
  assert.equal(staffEdit.response.status, 403);
  const stillBossText = db.prepare("SELECT value FROM settings WHERE key = 'auto_reply_text'").get();
  assert.equal(stillBossText.value, "客服不在线，稍后回复您");

  // 客服能读状态、能开关
  const staffRead = await request("/api/auto-reply", { cookie: staffCookie });
  assert.equal(staffRead.response.status, 200);
  assert.equal(staffRead.data.canEdit, false);
  assert.equal(staffRead.data.autoReply.text, "客服不在线，稍后回复您", "内容能看，只是不能改");

  const staffOff = await request("/api/auto-reply/switch", {
    method: "POST",
    cookie: staffCookie,
    body: { state: "off" }
  });
  assert.equal(staffOff.response.status, 200, JSON.stringify(staffOff.data));
  assert.equal(staffOff.data.autoReply.active, false);
  assert.equal(staffOff.data.autoReply.staffSwitch, "off");

  const staffOn = await request("/api/auto-reply/switch", {
    method: "POST",
    cookie: staffCookie,
    body: { state: "on" }
  });
  assert.equal(staffOn.data.autoReply.active, true);

  // 统计员看都不让看
  const viewerRead = await request("/api/auto-reply", { cookie: viewerCookie });
  assert.equal(viewerRead.response.status, 403);
  const viewerSwitch = await request("/api/auto-reply/switch", {
    method: "POST",
    cookie: viewerCookie,
    body: { state: "on" }
  });
  assert.equal(viewerSwitch.response.status, 403);

  // 超管关掉总开关，员工再开也没用
  await request("/api/admin/auto-reply", { method: "POST", cookie: bossCookie, body: { enabled: false } });
  const bossOff = await request("/api/auto-reply/switch", {
    method: "POST",
    cookie: staffCookie,
    body: { state: "on" }
  });
  assert.equal(bossOff.data.autoReply.active, false);
  assert.match(bossOff.data.autoReply.reason, /超级管理员/);
});
