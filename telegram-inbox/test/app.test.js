const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createTelegramService } = require("../src/telegram");
const { createWhatsAppService } = require("../src/whatsapp");
const { createTranslateService } = require("../src/translate");
const { createAIService, isAfterHours, isKeylessEndpoint, isPublicKeylessEndpoint, retryDelayMs } = require("../src/ai");
const { autoAssignConversation, saveSettings } = require("../src/assignment");
const { getStats } = require("../src/store");
const { createApp } = require("../src/app");
const { createAccountsService } = require("../src/accounts");
const { createLogger } = require("../src/util");

function startMockTelegram() {
  const sent = [];
  const mediaSent = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    const botMatch = url.pathname.match(/^\/bot([^/]+)\/getMe$/);

    if (botMatch) {
      if (botMatch[1] === "BAD") {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: false, description: "Unauthorized" }));
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        ok: true,
        result: {
          id: 123456,
          is_bot: true,
          first_name: "Test Bot",
          username: "test_bot"
        }
      }));
      return;
    }

    if (/^\/bot[^/]+\/getUpdates$/.test(url.pathname)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }

    if (url.pathname === "/botTEST/sendMessage") {
      const payload = JSON.parse(body || "{}");
      sent.push(payload);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        ok: true,
        result: { message_id: 9000 + sent.length, date: Math.floor(Date.now() / 1000) }
      }));
      return;
    }

    if (url.pathname === "/botTEST/sendPhoto" || url.pathname === "/botTEST/sendDocument") {
      mediaSent.push({
        method: url.pathname.split("/").pop(),
        contentType: req.headers["content-type"] || "",
        bodyLength: body.length,
        bodyText: Buffer.from(body).toString("latin1")
      });
      res.setHeader("content-type", "application/json");
      if (url.pathname.endsWith("sendPhoto")) {
        res.end(JSON.stringify({
          ok: true,
          result: {
            message_id: 9500 + mediaSent.length,
            date: Math.floor(Date.now() / 1000),
            photo: [{ file_id: "OUT_PHOTO", width: 100, height: 100 }]
          }
        }));
      } else {
        res.end(JSON.stringify({
          ok: true,
          result: {
            message_id: 9500 + mediaSent.length,
            date: Math.floor(Date.now() / 1000),
            document: { file_id: "OUT_DOC", file_name: "outbound.pdf", mime_type: "application/pdf" }
          }
        }));
      }
      return;
    }

    if (url.pathname === "/botTEST/getFile") {
      const payload = JSON.parse(body || "{}");
      const filePath = payload.file_id === "OCTET" ? "photos/file_octet.jpg" : "photos/file_1.jpg";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, result: { file_path: filePath } }));
      return;
    }

    if (url.pathname === "/file/botTEST/photos/file_1.jpg") {
      res.setHeader("content-type", "image/jpeg");
      res.end(Buffer.from("fake-image-bytes"));
      return;
    }

    if (url.pathname === "/file/botTEST/photos/file_octet.jpg") {
      res.setHeader("content-type", "application/octet-stream");
      res.end(Buffer.from("fake-octet-image-bytes"));
      return;
    }

    if (url.pathname === "/botTEST/getUpdates") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, result: [] }));
      return;
    }

    res.statusCode = 404;
    res.end("{}");
  });

  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        base: `http://127.0.0.1:${server.address().port}`,
        sent,
        mediaSent
      });
    });
  });
}

function startMockTranslate() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    const payload = body ? JSON.parse(body) : {};
    calls.push({ path: url.pathname, payload, query: Object.fromEntries(url.searchParams) });

    if (url.pathname.endsWith("/translate_a/single")) {
      const text = String(url.searchParams.get("q") || "");
      const target = String(url.searchParams.get("tl") || "en");
      const language = /[\u4e00-\u9fff]/.test(text) ? "zh-CN"
        : text.toLowerCase().includes("bonjour") ? "fr" : "en";
      let translatedText = text;
      if (target === "zh-CN") translatedText = "你好";
      else if (target === "en") translatedText = "Hello";
      else if (target === "ja") translatedText = "こんにちは";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify([[[translatedText, text, null, null, 10]], null, language]));
      return;
    }

    if (url.pathname.endsWith("/translate_a/t")) {
      const text = String(url.searchParams.get("q") || "");
      const target = String(url.searchParams.get("tl") || "en");
      const language = /[\u4e00-\u9fff]/.test(text) ? "zh-CN"
        : text.toLowerCase().includes("bonjour") ? "fr" : "en";
      let translatedText = text;
      if (target === "zh-CN") translatedText = "你好";
      else if (target === "en") translatedText = "Hello";
      else if (target === "ja") translatedText = "こんにちは";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify([[translatedText, language]]));
      return;
    }

    if (url.pathname.endsWith("/get")) {
      const text = String(url.searchParams.get("q") || "");
      const pair = String(url.searchParams.get("langpair") || "Autodetect|en").split("|");
      const target = pair[1] || "en";
      const language = /[\u4e00-\u9fff]/.test(text) ? "zh-CN"
        : text.toLowerCase().includes("bonjour") ? "fr" : "en";
      let translatedText = text;
      if (target === "zh-CN") translatedText = "你好";
      else if (target === "en") translatedText = "Hello";
      else if (target === "ja") translatedText = "こんにちは";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        responseData: { translatedText, detectedLanguage: language },
        responseStatus: 200,
        quotaFinished: false
      }));
      return;
    }

    if (url.pathname.endsWith("/language/translate/v2/detect")) {
      const text = String(payload.q || "");
      const language = /[\u4e00-\u9fff]/.test(text) ? "zh-CN"
        : text.toLowerCase().includes("bonjour") ? "fr" : "en";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: { detections: [[{ language, confidence: 0.99 }]] } }));
      return;
    }

    if (url.pathname.endsWith("/language/translate/v2")) {
      const text = String(payload.q || "");
      const target = String(payload.target || "en");
      let translatedText = text;
      if (target === "zh-CN") translatedText = "你好";
      else if (target === "en") translatedText = "Hello";
      else if (target === "ja") translatedText = "こんにちは";
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        data: { translations: [{ translatedText, detectedSourceLanguage: /[\u4e00-\u9fff]/.test(text) ? "zh-CN" : "en" }] }
      }));
      return;
    }

    res.statusCode = 404;
    res.end("{}");
  });

  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        base: `http://127.0.0.1:${server.address().port}`,
        calls
      });
    });
  });
}

function startMockAI({ requireKey = true } = {}) {
  const calls = [];
  const authHeaders = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method !== "POST" || url.pathname !== "/v1/chat/completions") {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    if (requireKey && req.headers.authorization !== "Bearer test-ai-key") {
      res.statusCode = 401;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { message: "bad key" } }));
      return;
    }
    const payload = JSON.parse(body || "{}");
    calls.push(payload);
    authHeaders.push(req.headers.authorization || null);
    const last = String(payload.messages?.at(-1)?.content || "");
    let content = "您好，已经收到您的问题，我们会尽快为您处理。";
    if (last.includes("退款")) content = "可以帮您核实退款进度，请提供订单号。";
    if (last.includes("只回复：OK")) content = "OK";
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        base: `http://127.0.0.1:${server.address().port}/v1`,
        calls,
        authHeaders
      });
    });
  });
}

function waitFor(check, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      try {
        if (check()) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > timeout) {
          clearInterval(timer);
          reject(new Error("等待条件超时"));
        }
      } catch (error) {
        clearInterval(timer);
        reject(error);
      }
    }, 20);
  });
}

function startMockWhatsApp() {
  const sent = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "POST" && url.pathname === "/PHONE/messages") {
      const payload = JSON.parse(body || "{}");
      sent.push(payload);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ messages: [{ id: "wamid.OUT_" + sent.length }] }));
      return;
    }
    if (req.method === "GET" && /^\/[^/]+$/.test(url.pathname)) {
      const phoneId = url.pathname.slice(1);
      res.setHeader("content-type", "application/json");
      if (phoneId === "BADPHONE") {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: "Unsupported get request" } }));
        return;
      }
      res.end(JSON.stringify({
        id: phoneId,
        display_phone_number: "+86 138 0000 0000",
        verified_name: "测试 WhatsApp"
      }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}`, sent });
    });
  });
}

function apiRequest(base, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (options.cookie) headers.cookie = options.cookie;
  if (options.origin) headers.origin = options.origin;
  return fetch(base + pathname, {
    method: options.method || "GET",
    headers,
    body
  }).then(async response => {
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
  assert.equal(response.status, 200, JSON.stringify(data));
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.length > 0);
  return cookies[0].split(";")[0];
}

test("per-account Telegram Bot service isolates chats and sends from its own token", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-bot-account-test-"));
  const mock = await startMockTelegram();
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass",
    adminDisplayName: "管理员",
    telegramToken: "TEST",
    telegramApiBase: mock.base,
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
    maxMessageLength: 4096,
    logLevel: "error"
  };
  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const now = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO channel_accounts
       (id, channel, owner_id, label, session_path, credentials_json, created_at, updated_at)
     VALUES (77, 'telegram_bot', 1, '@test_bot', ?, ?, ?, ?)`
  ).run(path.join(tempDir, "bot"), JSON.stringify({ token: "TEST" }), new Date(now * 1000).toISOString(), new Date(now * 1000).toISOString());
  const telegram = createTelegramService({
    db,
    config,
    logger,
    token: "TEST",
    accountId: 77
  });
  t.after(async () => {
    await telegram.stop();
    db.close();
    await new Promise(resolve => mock.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  await telegram.start();
  assert.equal(telegram.status().me.username, "test_bot");

  const result = await telegram.ingestUpdate({
    update_id: 1,
    message: {
      message_id: 501,
      date: now,
      chat: { id: 555, type: "private", first_name: "客户" },
      from: { id: 555, first_name: "客户", is_bot: false },
      text: "你好"
    }
  });
  assert.ok(result.conversationId);
  const conversation = db.prepare("SELECT * FROM conversations WHERE id = ?").get(result.conversationId);
  assert.equal(conversation.account_id, 77);
  assert.equal(conversation.telegram_chat_id, "tgbot:77:555");

  await telegram.sendReply(conversation, "收到", { id: 1, displayName: "客服" });
  assert.equal(String(mock.sent.at(-1).chat_id), "555");
  assert.equal(mock.sent.at(-1).text, "收到");
});

test("Telegram support inbox end-to-end API", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-test-"));
  const mock = await startMockTelegram();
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
    telegramToken: "TEST",
    telegramApiBase: mock.base,
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    maxMessageLength: 4096,
    supportWhatsAppNumber: "+86 138-0013-8000",
    supportTelegramBot: "@demo_support_bot",
    logLevel: "error"
  };

  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  const bootstrap = bootstrapAdmin(db, config);
  assert.equal(bootstrap.created, true);
  assert.equal(bootstrap.username, "admin");

  const broadcastEvents = [];
  const broadcaster = createBroadcaster(logger);
  const broadcast = broadcaster.broadcast.bind(broadcaster);
  broadcaster.broadcast = (event, targetUserId = null) => {
    broadcastEvents.push(event);
    broadcast(event, targetUserId);
  };
  const telegram = createTelegramService({ db, config, logger, broadcaster });
  const accounts = createAccountsService({ db, config, logger });
  const app = createApp({ db, config, telegram, broadcaster, logger, accounts });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await telegram.stop();
    broadcaster.close();
    db.close();
    await new Promise(resolve => mock.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const now = Math.floor(Date.now() / 1000);

  await t.test("health endpoint is public", async () => {
    const { response, data } = await apiRequest(base, "/api/health");
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.telegramConfigured, true);
  });

  await t.test("root opens the workbench login and /go stays the customer page", async () => {
    const root = await fetch(base + "/", { redirect: "manual" });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), "/app");

    const rootWithInvite = await fetch(base + "/?invite=ABCD1234", { redirect: "manual" });
    assert.equal(rootWithInvite.status, 302);
    assert.equal(rootWithInvite.headers.get("location"), "/app?invite=ABCD1234");

    const customerPage = await fetch(base + "/go");
    assert.equal(customerPage.status, 200);

    const appPage = await fetch(base + "/app");
    assert.equal(appPage.status, 200);
    assert.match(await appPage.text(), /<div id="app"|<title>/);

    const index = await fetch(base + "/index.html", { redirect: "manual" });
    assert.equal(index.status, 302);
    assert.equal(index.headers.get("location"), "/app");
  });

  await t.test("support redirect page exposes WhatsApp and Telegram links", async () => {
    const { response, data } = await apiRequest(base, "/go");
    assert.equal(response.status, 200);
    assert.match(data.raw, /Want to video chat with me\?/);
    assert.match(data.raw, /WhatsApp/);
    assert.match(data.raw, /Telegram/);
    assert.match(data.raw, /https:\/\/wa\.me\/8613800138000/);
    assert.doesNotMatch(data.raw, /\?text=/);
    assert.match(data.raw, /https:\/\/t\.me\/demo_support_bot/);

    const whatsapp = await fetch(base + "/go?to=whatsapp", { redirect: "manual" });
    assert.equal(whatsapp.status, 302);
    assert.match(whatsapp.headers.get("location"), /^https:\/\/wa\.me\/8613800138000$/);

    const telegram = await fetch(base + "/go?to=telegram", { redirect: "manual" });
    assert.equal(telegram.status, 302);
    assert.match(telegram.headers.get("location"), /^https:\/\/t\.me\/demo_support_bot$/);
  });

  await t.test("ingest inbound text creates conversation and unread", async () => {
    const result = await telegram.ingestUpdate({
      update_id: 1,
      message: {
        message_id: 100,
        date: now,
        chat: { id: 555, type: "private", username: "alice" },
        from: { id: 555, first_name: "Alice", username: "alice" },
        text: "你好，我想咨询"
      }
    });
    assert.equal(result.created, true);
    assert.equal(result.conversation.title, "Alice");
    assert.equal(result.conversation.unreadCount, 1);
    assert.ok(broadcastEvents.some(event =>
      event.type === "message.created" && event.message?.body === "你好，我想咨询"
    ));

    const duplicate = await telegram.ingestUpdate({
      update_id: 1,
      message: {
        message_id: 100,
        date: now,
        chat: { id: 555, type: "private", username: "alice" },
        from: { id: 555, first_name: "Alice", username: "alice" },
        text: "你好，我想咨询"
      }
    });
    assert.equal(duplicate.duplicate, true);
  });

  const adminCookie = await login(base, "admin", "admin-pass-123");
  let conversationId;

  await t.test("admin can change customer page links without restart", async () => {
    const before = await apiRequest(base, "/api/admin/support-links", { cookie: adminCookie });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.support.whatsappNumber, "8613800138000");
    assert.equal(before.data.support.telegramTarget, "demo_support_bot");

    const updated = await apiRequest(base, "/api/admin/support-links", {
      method: "POST",
      cookie: adminCookie,
      body: {
        whatsappNumber: "+86 139-0000-1111",
        telegramTarget: "@new_support_bot"
      }
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.support.whatsappNumber, "8613900001111");
    assert.equal(updated.data.support.telegramTarget, "new_support_bot");
    assert.equal(updated.data.support.whatsappUrl, "https://wa.me/8613900001111");
    assert.equal(updated.data.support.telegramUrl, "https://t.me/new_support_bot");

    const page = await apiRequest(base, "/go");
    assert.equal(page.response.status, 200);
    assert.match(page.data.raw, /https:\/\/wa\.me\/8613900001111/);
    assert.match(page.data.raw, /https:\/\/t\.me\/new_support_bot/);

    const invalid = await apiRequest(base, "/api/admin/support-links", {
      method: "POST",
      cookie: adminCookie,
      body: { whatsappNumber: "abc", telegramTarget: "bad name" }
    });
    assert.equal(invalid.response.status, 400);
  });

  await t.test("admin can generate and serve a clickable customer image", async () => {
    const before = await apiRequest(base, "/api/admin/support-image", { cookie: adminCookie });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.image.imageUrl, "");
    assert.deepEqual(before.data.image.hotspots, []);

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const hotspots = [
      { channel: "whatsapp", x: 7.778, y: 32.5, width: 84.444, height: 21.25 },
      { channel: "telegram", x: 7.778, y: 56.875, width: 84.444, height: 21.25 }
    ];
    const upload = await fetch(base + "/api/admin/support-image", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-hotspots": encodeURIComponent(JSON.stringify(hotspots))
      },
      body: png
    });
    const uploaded = await upload.json();
    assert.equal(upload.status, 200, JSON.stringify(uploaded));
    assert.match(uploaded.image.imageUrl, /^\/support-image\?v=/);
    assert.equal(uploaded.image.hotspots.length, 2);
    assert.equal(uploaded.image.stale, false);

    const served = await fetch(base + "/support-image");
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);

    const page = await apiRequest(base, "/go");
    assert.equal(page.response.status, 200);
    assert.match(page.data.raw, /\/support-image\?v=/);
    assert.match(page.data.raw, /class="hotspot whatsapp"/);
    assert.match(page.data.raw, /class="hotspot telegram"/);
    assert.match(page.data.raw, /https:\/\/wa\.me\/8613900001111/);
    assert.match(page.data.raw, /https:\/\/t\.me\/new_support_bot/);

    const invalid = await fetch(base + "/api/admin/support-image", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-hotspots": encodeURIComponent(JSON.stringify(hotspots))
      },
      body: Buffer.from("not an image")
    });
    assert.equal(invalid.status, 400);

    const cleared = await apiRequest(base, "/api/admin/support-image", {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.data.image.imageUrl, "");
  });

  await t.test("workbench assets are not cached so client updates land immediately", async () => {
    for (const asset of ["/app.js", "/style.css"]) {
      const response = await fetch(base + asset);
      assert.equal(response.status, 200, asset);
      assert.equal(response.headers.get("cache-control"), "no-cache", asset);
    }
  });

  await t.test("conversation list carries group name so admins can group by team", async () => {
    const now = new Date().toISOString();
    const groupId = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
    ).run("分组测试组", now, now).lastInsertRowid);
    const convId = Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, group_id, title, created_at, updated_at, last_message_at)
       VALUES (?, 'telegram', ?, '分组测试客户', ?, ?, ?)`
    ).run("group-name-chat", groupId, now, now, now).lastInsertRowid);

    const list = await apiRequest(base, "/api/conversations?scope=all&status=all&limit=100", { cookie: adminCookie });
    assert.equal(list.response.status, 200);
    const item = list.data.items.find(conversation => conversation.id === convId);
    assert.ok(item, "分组会话应出现在列表里");
    assert.equal(item.groupId, groupId);
    assert.equal(item.groupName, "分组测试组");

    db.prepare("DELETE FROM conversations WHERE id = ?").run(convId);
    db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
  });

  await t.test("group stats break totals down per team and keep ungrouped apart", async () => {
    const now = new Date().toISOString();
    const groupId = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
    ).run("统计测试组", now, now).lastInsertRowid);
    const inGroup = Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, group_id, title, created_at, updated_at, last_message_at)
       VALUES (?, 'telegram', ?, '组内客户', ?, ?, ?)`
    ).run("stats-group-chat", groupId, now, now, now).lastInsertRowid);
    const loose = Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at, last_message_at)
       VALUES (?, 'telegram', '未分组客户', ?, ?, ?)`
    ).run("stats-loose-chat", now, now, now).lastInsertRowid);
    const duplicateIds = ["tgbot:1:dup-1", "tgbot:2:dup-1"].map((chatKey, index) => Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, group_id, title, created_at, updated_at, last_message_at)
       VALUES (?, 'telegram', ?, ?, ?, ?, ?)`
    ).run(chatKey, groupId, `重复客户${index}`, now, now, now).lastInsertRowid));

    const data = await apiRequest(base, "/api/stats/groups?days=1", { cookie: adminCookie });
    assert.equal(data.response.status, 200);
    const row = data.data.groups.find(group => group.groupId === groupId);
    assert.ok(row, "应包含该小组");
    assert.equal(row.groupName, "统计测试组");
    assert.ok(row.totals.newConversations >= 1, "组内会话应计入该组进人");
    const ungrouped = data.data.groups.find(group => group.groupId === null);
    assert.ok(ungrouped, "未分组会话应单列");
    assert.equal(ungrouped.groupName, "未分组");
    assert.ok(ungrouped.totals.newConversations >= 1);
    assert.ok(data.data.totals.newConversations >= row.totals.newConversations);
    assert.ok(row.duplicates >= 1, "同组同客户多号进入应计入该组重复人数");
    assert.equal(ungrouped.duplicates, 0);

    db.prepare("DELETE FROM conversations WHERE id IN (?, ?, ?, ?)").run(inGroup, loose, ...duplicateIds);
    db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
  });

  await t.test("workbench shell inlines styles so a dropped stylesheet request cannot blank the layout", async () => {
    const html = await (await fetch(base + "/app")).text();
    assert.doesNotMatch(html, /<link rel="stylesheet"/);
    assert.match(html, /<style>/);
    assert.match(html, /\.sidebar\b/);
  });

  await t.test("screen board decorative layers never swallow clicks", async () => {
    const css = await (await fetch(base + "/screen.css")).text();
    const blocks = css.split("}").filter(block => block.includes('content: ""'));
    assert.ok(blocks.length >= 3);
    for (const block of blocks) {
      assert.match(block, /pointer-events:\s*none/, block.trim().slice(0, 80));
    }
    const closeRule = css.slice(css.indexOf(".screen-close {"), css.indexOf(".screen-close {") + 220);
    assert.match(closeRule, /z-index:\s*2/);
    assert.match(css, /@keyframes screen-pulse/);
    assert.match(css, /@media \(max-width: 1240px\)/);
    assert.equal(css.split("{").length, css.split("}").length);
  });

  await t.test("download page is public", async () => {
    const response = await fetch(base + "/download");
    assert.equal(response.status, 200);
    assert.match(await response.text(), /下载 Windows 版/);
  });

  await t.test("notification sounds are public", async () => {
    for (const file of ["/notification.wav", "/sounds/chime.wav", "/sounds/bright.wav", "/sounds/soft.wav"]) {
      const response = await fetch(base + file);
      assert.equal(response.status, 200, file);
      assert.match(response.headers.get("content-type") || "", /audio/, file);
      assert.ok((await response.arrayBuffer()).byteLength > 1000, file);
    }
  });

  await t.test("admin can generate and share one-tap channel cards", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const created = await fetch(base + "/api/admin/share-cards", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-channel": "whatsapp"
      },
      body: png
    });
    const createdData = await created.json();
    assert.equal(created.status, 201, JSON.stringify(createdData));
    const card = createdData.card;
    assert.match(card.code, /^[A-Za-z0-9_-]{6,32}$/);
    assert.equal(card.channel, "whatsapp");
    assert.equal(card.targetUrl, "https://wa.me/8613900001111");
    assert.equal(card.sharePath, `/s/${card.code}`);
    assert.equal(card.imageUrl, `/share-cards/${card.code}/image`);

    const list = await apiRequest(base, "/api/admin/share-cards", { cookie: adminCookie });
    assert.equal(list.response.status, 200);
    assert.equal(list.data.cards.length, 1);
    assert.equal(list.data.cards[0].code, card.code);

    const image = await fetch(base + card.imageUrl);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);

    const direct = await fetch(base + card.sharePath, {
      redirect: "manual",
      headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" }
    });
    assert.equal(direct.status, 302);
    assert.equal(direct.headers.get("location"), "https://wa.me/8613900001111");

    const preview = await fetch(base + card.sharePath + "?preview=1");
    assert.equal(preview.status, 200);
    const previewHtml = await preview.text();
    assert.match(previewHtml, /property="og:title"/);
    assert.match(previewHtml, /property="og:image"/);
    assert.match(previewHtml, new RegExp(`/share-cards/${card.code}/image`));
    assert.match(previewHtml, /https:\/\/wa\.me\/8613900001111/);

    const bot = await fetch(base + card.sharePath, {
      headers: { "user-agent": "facebookexternalhit/1.1" }
    });
    assert.equal(bot.status, 200);
    assert.match(await bot.text(), /property="og:image"/);

    const qr = await apiRequest(base, `/api/admin/share-cards/${card.id}/qr`, { cookie: adminCookie });
    assert.equal(qr.response.status, 200);
    assert.match(qr.data.qrDataUrl, /^data:image\/png;base64,/);
    assert.equal(qr.data.shareUrl, `${base}${card.sharePath}`);

    const telegram = await fetch(base + "/api/admin/share-cards", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-channel": "telegram"
      },
      body: png
    });
    const telegramData = await telegram.json();
    assert.equal(telegram.status, 201, JSON.stringify(telegramData));
    assert.equal(telegramData.card.targetUrl, "https://t.me/new_support_bot");

    const invalid = await fetch(base + "/api/admin/share-cards", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-channel": "whatsapp"
      },
      body: Buffer.from("not an image")
    });
    assert.equal(invalid.status, 400);

    const deleted = await apiRequest(base, `/api/admin/share-cards/${card.id}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(deleted.response.status, 200);

    const goneImage = await fetch(base + card.imageUrl);
    assert.equal(goneImage.status, 404);
    const goneShare = await fetch(base + card.sharePath, { redirect: "manual" });
    assert.equal(goneShare.status, 404);
  });

  await t.test("admin can list conversation and messages", async () => {
    const list = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: adminCookie
    });
    assert.equal(list.response.status, 200);
    assert.equal(list.data.items.length, 1);
    conversationId = list.data.items[0].id;
    assert.equal(list.data.items[0].unreadCount, 1);

    const messages = await apiRequest(
      base,
      `/api/conversations/${conversationId}/messages`,
      { cookie: adminCookie }
    );
    assert.equal(messages.response.status, 200);
    assert.equal(messages.data.messages.length, 1);
    assert.equal(messages.data.messages[0].body, "你好，我想咨询");

    const read = await apiRequest(
      base,
      `/api/conversations/${conversationId}/read`,
      { method: "POST", cookie: adminCookie }
    );
    assert.equal(read.response.status, 200);

    const unread = await apiRequest(
      base,
      `/api/conversations/${conversationId}/unread`,
      { method: "POST", cookie: adminCookie }
    );
    assert.equal(unread.response.status, 200);
    assert.equal(unread.data.unreadCount, 1);
    const unreadList = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: adminCookie
    });
    assert.equal(unreadList.data.items[0].unreadCount, 1);
    const unreadStats = await apiRequest(base, "/api/stats?days=1", { cookie: adminCookie });
    assert.equal(unreadStats.data.stats.totals.unread, 1);

    const readAgain = await apiRequest(
      base,
      `/api/conversations/${conversationId}/read`,
      { method: "POST", cookie: adminCookie }
    );
    assert.equal(readAgain.response.status, 200);
  });

  let agent1Cookie;
  let agent2Id;
  let viewerCookie;
  let viewerId;

  await t.test("admin can create agents", async () => {
    const first = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "agent1", displayName: "客服一", password: "agent-pass-1", role: "agent" }
    });
    assert.equal(first.response.status, 201);

    const second = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "agent2", displayName: "客服二", password: "agent-pass-2", role: "agent" }
    });
    assert.equal(second.response.status, 201);
    agent2Id = second.data.user.id;

    agent1Cookie = await login(base, "agent1", "agent-pass-1");

    const denied = await apiRequest(base, "/api/admin/support-links", { cookie: agent1Cookie });
    assert.equal(denied.response.status, 403);

    const deniedImage = await apiRequest(base, "/api/admin/support-image", { cookie: agent1Cookie });
    assert.equal(deniedImage.response.status, 403);

    const deniedCards = await apiRequest(base, "/api/admin/share-cards", { cookie: agent1Cookie });
    assert.equal(deniedCards.response.status, 403);
  });

  await t.test("admin can create a read-only viewer account", async () => {
    const created = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "viewer", displayName: "统计员", password: "viewer-pass-1", role: "viewer" }
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.user.role, "viewer");
    viewerId = created.data.user.id;
    viewerCookie = await login(base, "viewer", "viewer-pass-1");
  });

  await t.test("only admins can assign conversations and agents see only their own", async () => {
    const me = await apiRequest(base, "/api/auth/me", { cookie: agent1Cookie });
    assert.equal(me.response.status, 200);

    const hiddenBefore = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent1Cookie
    });
    assert.equal(hiddenBefore.response.status, 200);
    assert.equal(hiddenBefore.data.total, 0);
    assert.equal(hiddenBefore.data.counts.all, 0);
    assert.equal(hiddenBefore.data.counts.unassigned, 0);

    const detailBefore = await apiRequest(base, `/api/conversations/${conversationId}`, {
      cookie: agent1Cookie
    });
    assert.equal(detailBefore.response.status, 404);

    const selfAssign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: agent1Cookie,
      body: { assigneeId: me.data.user.id }
    });
    assert.equal(selfAssign.response.status, 404);

    const adminAssign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: me.data.user.id }
    });
    assert.equal(adminAssign.response.status, 200);
    assert.equal(adminAssign.data.conversation.assigneeId, me.data.user.id);
    assert.ok(adminAssign.data.conversation.assignedAt);

    const visible = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent1Cookie
    });
    assert.equal(visible.response.status, 200);
    assert.equal(visible.data.total, 1);
    assert.equal(visible.data.items[0].assigneeId, me.data.user.id);
    assert.equal(visible.data.counts.mine, 1);
    assert.equal(visible.data.counts.unassigned, 0);

    // 派单只给超管和组长：普通客服不能把客户转给别人
    const otherAssign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: agent1Cookie,
      body: { assigneeId: agent2Id }
    });
    assert.equal(otherAssign.response.status, 403);
    assert.match(otherAssign.data.error, /超级管理员和组长/);

    const adminAssign2 = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: agent2Id }
    });
    assert.equal(adminAssign2.response.status, 200);
    assert.equal(adminAssign2.data.conversation.assigneeId, agent2Id);

    const hiddenAfter = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent1Cookie
    });
    assert.equal(hiddenAfter.response.status, 200);
    assert.equal(hiddenAfter.data.total, 0);
    assert.equal(hiddenAfter.data.items.length, 0);

    for (const [method, path] of [
      ["GET", `/api/conversations/${conversationId}`],
      ["GET", `/api/conversations/${conversationId}/messages`],
      ["POST", `/api/conversations/${conversationId}/messages`],
      ["POST", `/api/conversations/${conversationId}/read`],
      ["PATCH", `/api/conversations/${conversationId}`]
    ]) {
      const body = method === "POST" && path.endsWith("/messages")
        ? { text: "不应该发送成功" }
        : method === "PATCH" ? { status: "closed" } : undefined;
      const denied = await apiRequest(base, path, { method, cookie: agent1Cookie, body });
      assert.equal(denied.response.status, 404, `${method} ${path}`);
    }

    const agent2Cookie = await login(base, "agent2", "agent-pass-2");
    const agent2List = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent2Cookie
    });
    assert.equal(agent2List.response.status, 200);
    assert.equal(agent2List.data.total, 1);
    assert.equal(agent2List.data.items[0].assigneeId, agent2Id);
    assert.equal(agent2List.data.counts.mine, 1);

    const reassign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: me.data.user.id }
    });
    assert.equal(reassign.response.status, 200);
    assert.equal(reassign.data.conversation.assigneeId, me.data.user.id);
  });

  await t.test("agent can reply through Telegram API", async () => {
    const result = await apiRequest(base, `/api/conversations/${conversationId}/messages`, {
      method: "POST",
      cookie: agent1Cookie,
      body: { text: "您好，请稍等" }
    });
    assert.equal(result.response.status, 201);
    assert.equal(result.data.message.direction, "out");
    assert.equal(result.data.message.body, "您好，请稍等");
    assert.equal(result.data.message.deliveryStatus, "sent");
    assert.equal(mock.sent.length, 1);
    assert.equal(String(mock.sent[0].chat_id), "555");
    assert.equal(mock.sent[0].text, "您好，请稍等");
    assert.ok(broadcastEvents.some(event =>
      event.type === "message.created" && event.message?.direction === "out"
    ));
  });

  await t.test("outbound document and photo are sent and stored", async () => {
    // 会话归谁谁才能回话：这个会话分给了客服一，发消息用客服一的身份
    const documentUpload = await fetch(`${base}/api/conversations/${conversationId}/media`, {
      method: "POST",
      headers: {
        cookie: agent1Cookie,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("报价单.pdf"),
        "x-file-type": "application/pdf",
        "x-caption": encodeURIComponent("这是报价单")
      },
      body: Buffer.from("fake-pdf")
    });
    assert.equal(documentUpload.status, 201);
    const documentData = await documentUpload.json();
    assert.equal(documentData.message.type, "document");
    assert.equal(documentData.message.meta.fileName, "报价单.pdf");
    assert.equal(documentData.message.body, "这是报价单");
    assert.equal(documentData.message.deliveryStatus, "sent");
    assert.equal(mock.mediaSent[0].method, "sendDocument");
    assert.match(mock.mediaSent[0].contentType, /multipart\/form-data/);

    const photoUpload = await fetch(`${base}/api/conversations/${conversationId}/media`, {
      method: "POST",
      headers: {
        cookie: agent1Cookie,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("photo.jpg"),
        "x-file-type": "image/jpeg"
      },
      body: Buffer.from("fake-jpg")
    });
    assert.equal(photoUpload.status, 201);
    const photoData = await photoUpload.json();
    assert.equal(photoData.message.type, "photo");
    assert.equal(photoData.message.deliveryStatus, "sent");
    assert.equal(mock.mediaSent[1].method, "sendPhoto");
    assert.ok(photoData.message.meta.localFile, "外发图片应落盘缓存");
    assert.ok(fs.existsSync(path.join(tempDir, "outbound-media", photoData.message.meta.localFile)));

    const proxied = await fetch(`${base}/api/messages/${photoData.message.id}/media`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(proxied.status, 200);
    assert.equal(proxied.headers.get("content-type"), "image/jpeg");
    // 外发媒体已落盘，直接读本地文件，不再回源 Telegram
    assert.equal(Buffer.from(await proxied.arrayBuffer()).toString(), "fake-jpg");
  });

  await t.test("APK 安装包按文件发送，客户收到原始安装包", async () => {
    const directRes = await fetch(mock.base + "/botTEST/getMe").catch(e => null);
    const now = new Date().toISOString();
    const conversationId = Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at, last_message_at, assignee_id)
       VALUES (?, 'telegram', '安装包测试客户', ?, ?, ?, (SELECT id FROM users WHERE username = 'admin'))`
    ).run("apk-test-chat", now, now, now).lastInsertRowid);
    const apk = Buffer.alloc(4096, 7);
    const upload = await fetch(`${base}/api/conversations/${conversationId}/media`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("客户安装包.apk"),
        "x-file-type": "application/vnd.android.package-archive",
        "x-caption": encodeURIComponent("点开安装")
      },
      body: apk
    });
    const data = await upload.json();
    assert.equal(upload.status, 201, JSON.stringify(data));
    assert.equal(data.message.type, "document", "APK 必须按文件发送，不能当图片");
    assert.equal(data.message.meta.fileName, "客户安装包.apk");
    assert.equal(data.message.meta.mimeType, "application/vnd.android.package-archive");
    assert.equal(data.message.meta.fileSize, 4096);
    assert.equal(data.message.body, "点开安装");

    const sent = mock.mediaSent[mock.mediaSent.length - 1];
    assert.equal(sent.method, "sendDocument");
    assert.ok(sent.bodyLength > apk.length, "multipart 请求体应包含文件内容");
    assert.match(sent.bodyText, /filename="/);
    assert.match(sent.bodyText, /apk/);

    const cleanup = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(cleanup.response.status, 200, JSON.stringify(cleanup.data));
  });

  await t.test("飞机号（telegram_user）会话的附件请求不再被渠道判断拦截", async () => {
    const now = new Date().toISOString();
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
    const accountId = Number(db.prepare(
      `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
       VALUES ('telegram_user', ?, '附件测试飞机号', ?, ?, ?)`
    ).run(adminId, path.join(tempDir, "apk-account"), now, now).lastInsertRowid);
    const conversationId = Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, account_id, title, created_at, updated_at, last_message_at, assignee_id)
       VALUES (?, 'telegram_user', ?, '飞机号测试客户', ?, ?, ?, (SELECT id FROM users WHERE username = 'admin'))`
    ).run("apk-user-chat", accountId, now, now, now).lastInsertRowid);

    const upload = await fetch(`${base}/api/conversations/${conversationId}/media`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("客服客户端.apk"),
        "x-file-type": "application/vnd.android.package-archive"
      },
      body: Buffer.alloc(1024, 1)
    });
    const data = await upload.json();
    assert.equal(upload.status, 503, JSON.stringify(data));
    assert.doesNotMatch(String(data.error), /暂不支持出站附件/);

    await apiRequest(base, `/api/conversations/${conversationId}`, { method: "DELETE", cookie: adminCookie });
    db.prepare("DELETE FROM channel_accounts WHERE id = ?").run(accountId);
  });

  // 管理员一键删除客户信息：勾选批量删除 + 清理昨日之前
  await t.test("admin can bulk-delete conversations and messages cascade", async () => {
    const now = new Date().toISOString();
    const insertConv = (chatKey, title, createdAt, groupId) => Number(db.prepare(
      groupId
        ? `INSERT INTO conversations (telegram_chat_id, channel, group_id, title, created_at, updated_at, last_message_at)
           VALUES (?, 'telegram', ?, ?, ?, ?, ?)`
        : `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at, last_message_at)
           VALUES (?, 'telegram', ?, ?, ?, ?)`
    ).run(...(groupId ? [chatKey, groupId] : [chatKey]), title, createdAt, now, now).lastInsertRowid);

    // 两个超管分组 + 一个未分组，覆盖不同 created_at
    const groupA = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
    ).run("批量删除A组", now, now).lastInsertRowid);
    const groupB = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)"
    ).run("批量删除B组", now, now).lastInsertRowid);

    const aOld = insertConv("bulk-a-old", "A组老客户", "2020-01-01T00:00:00", groupA);
    const aNew = insertConv("bulk-a-new", "A组新客户", now, groupA);
    const bOld = insertConv("bulk-b-old", "B组老客户", "2020-01-01T00:00:00", groupB);
    const loose = insertConv("bulk-loose", "未分组客户", "2020-01-01T00:00:00", null);

    const insertMessage = (conversationId, body) => db.prepare(
      "INSERT INTO messages (conversation_id, direction, sender_name, body, created_at) VALUES (?, 'in', '客户', ?, ?)"
    ).run(conversationId, body, now);
    insertMessage(aOld, "A组老消息");
    insertMessage(bOld, "B组老消息");

    // 组长没有删除权限（删除只归超管），这里用超管建一个组长来验证
    const leaderRes = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "bulk_leader", displayName: "批量删除组长", password: "bulk-leader-pass", role: "admin", groupId: groupA }
    });
    assert.equal(leaderRes.response.status, 201, JSON.stringify(leaderRes.data));
    const leaderCookie = await login(base, "bulk_leader", "bulk-leader-pass");

    // 普通客服没有管理员权限
    const agentRes = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "bulk_agent", displayName: "批量删除客服", password: "bulk-agent-pass", role: "agent", groupId: groupA }
    });
    assert.equal(agentRes.response.status, 201, JSON.stringify(agentRes.data));
    const agentCookie = await login(base, "bulk_agent", "bulk-agent-pass");
    const denied = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: agentCookie, body: { ids: [aOld] }
    });
    assert.equal(denied.response.status, 403, JSON.stringify(denied.data));

    // 组长没有删除权限：按日期、按勾选都拦掉，本组也不行
    for (const body of [{}, { beforeDate: "2025-01-01" }, { ids: [aOld] }, { ids: [aNew, bOld, loose] }]) {
      const deniedLeader = await apiRequest(base, "/api/conversations/bulk-delete", {
        method: "POST", cookie: leaderCookie, body
      });
      assert.equal(deniedLeader.response.status, 403, JSON.stringify(deniedLeader.data));
    }
    assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations WHERE id = ?").get(aOld).c, 1, "组长删不动");

    // 超管：无参数报 400
    const empty = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: adminCookie, body: {}
    });
    assert.equal(empty.response.status, 400, JSON.stringify(empty.data));

    // 超管按 beforeDate 一键清理：全站"昨日之前"，昨日的都清掉，今天的不动
    const superBefore = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: adminCookie, body: { beforeDate: "2025-01-01" }
    });
    assert.equal(superBefore.response.status, 200, JSON.stringify(superBefore.data));
    assert.equal(superBefore.data.deleted, 3, "超管删全站昨日之前");
    for (const id of [aOld, bOld, loose]) {
      assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations WHERE id = ?").get(id).c, 0);
    }
    assert.equal(db.prepare("SELECT COUNT(*) c FROM messages WHERE conversation_id = ?").get(aOld).c, 0, "消息级联清空");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM messages WHERE conversation_id = ?").get(bOld).c, 0, "消息级联清空");
    assert.ok(db.prepare("SELECT COUNT(*) c FROM conversations WHERE id = ?").get(aNew).c === 1, "昨日之后的会话保留");

    // 超管按 ids 勾选：跨组也能删
    const byIds = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: adminCookie, body: { ids: [aNew] }
    });
    assert.equal(byIds.response.status, 200, JSON.stringify(byIds.data));
    assert.equal(byIds.data.deleted, 1);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations WHERE id = ?").get(aNew).c, 0);

    // 清理用到的临时数据和账号
    db.prepare("DELETE FROM conversations WHERE id IN (?, ?, ?, ?)").run(aOld, aNew, bOld, loose);
    for (const userId of [leaderRes.data.user.id, agentRes.data.user.id]) {
      await apiRequest(base, `/api/users/${userId}`, { method: "DELETE", cookie: adminCookie });
    }
    db.prepare("DELETE FROM groups WHERE id IN (?, ?)").run(groupA, groupB);
  });

  await t.test("inbound photo media is proxied with auth", async () => {
    const photo = await telegram.ingestUpdate({
      update_id: 2,
      message: {
        message_id: 101,
        date: now + 1,
        chat: { id: 555, type: "private", username: "alice" },
        from: { id: 555, first_name: "Alice", username: "alice" },
        photo: [{ file_id: "FILE1", width: 100, height: 100, file_size: 16 }],
        caption: "产品图"
      }
    });
    assert.equal(photo.message.type, "photo");

    const media = await fetch(`${base}/api/messages/${photo.message.id}/media`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(media.status, 200);
    assert.equal(media.headers.get("content-type"), "image/jpeg");
    assert.match(media.headers.get("content-disposition"), /^inline;/);
    assert.equal(Buffer.from(await media.arrayBuffer()).toString(), "fake-image-bytes");

    const octetPhoto = await telegram.ingestUpdate({
      update_id: 3,
      message: {
        message_id: 102,
        date: now + 2,
        chat: { id: 555, type: "private", username: "alice" },
        from: { id: 555, first_name: "Alice", username: "alice" },
        photo: [{ file_id: "OCTET", width: 100, height: 100, file_size: 21 }],
        caption: "无 MIME 图片"
      }
    });
    const octetMedia = await fetch(`${base}/api/messages/${octetPhoto.message.id}/media`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(octetMedia.status, 200);
    assert.equal(octetMedia.headers.get("content-type"), "image/jpeg");
    assert.match(octetMedia.headers.get("content-disposition"), /^inline;/);
    assert.equal(Buffer.from(await octetMedia.arrayBuffer()).toString(), "fake-octet-image-bytes");

    const anonymous = await fetch(`${base}/api/messages/${photo.message.id}/media`);
    assert.equal(anonymous.status, 401);

    // 收到图片后应落盘缓存，之后显示不再依赖回源 Telegram
    let cachedMeta = {};
    for (let attempt = 0; attempt < 60 && !cachedMeta.localFile; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const row = db.prepare("SELECT meta_json FROM messages WHERE id = ?").get(photo.message.id);
      cachedMeta = JSON.parse(row?.meta_json || "{}");
    }
    assert.ok(cachedMeta.localFile, "图片应已落盘到 inbound-media");
    assert.ok(fs.existsSync(path.join(tempDir, "inbound-media", cachedMeta.localFile)));

    const localMedia = await fetch(`${base}/api/messages/${photo.message.id}/media`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(localMedia.status, 200);
    assert.equal(localMedia.headers.get("content-type"), "image/jpeg");
    assert.match(localMedia.headers.get("content-disposition"), /^inline;/);
    assert.equal(Buffer.from(await localMedia.arrayBuffer()).toString(), "fake-image-bytes");
  });

  await t.test("conversation tags and notes are saved, searched and validated", async () => {
    const saved = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tags: ["高意向", "报价", "高意向"], notes: "客户想了解企业版，预算 2 万" }
    });
    assert.equal(saved.response.status, 200);
    assert.deepEqual(saved.data.conversation.tags, ["高意向", "报价"]);
    assert.equal(saved.data.conversation.notes, "客户想了解企业版，预算 2 万");

    const detail = await apiRequest(base, `/api/conversations/${conversationId}`, {
      cookie: agent1Cookie
    });
    assert.equal(detail.response.status, 200);
    assert.deepEqual(detail.data.conversation.tags, ["高意向", "报价"]);

    for (const query of ["高意向", "预算 2 万"]) {
      const found = await apiRequest(
        base,
        `/api/conversations?scope=all&status=all&q=${encodeURIComponent(query)}`,
        { cookie: adminCookie }
      );
      assert.equal(found.response.status, 200);
      assert.equal(found.data.total, 1);
      assert.equal(found.data.items[0].id, conversationId);
    }

    const badType = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tags: "高意向" }
    });
    assert.equal(badType.response.status, 400);

    const tooMany = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tags: Array.from({ length: 9 }, (_, index) => `标签${index}`) }
    });
    assert.equal(tooMany.response.status, 400);

    const longTag = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { tags: ["x".repeat(21)] }
    });
    assert.equal(longTag.response.status, 400);

    const longNotes = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { notes: "x".repeat(2001) }
    });
    assert.equal(longNotes.response.status, 400);
  });

  await t.test("canned replies CRUD and permissions", async () => {
    const created = await apiRequest(base, "/api/canned-replies", {
      method: "POST",
      cookie: adminCookie,
      body: { title: "报价说明", content: "您好，企业版报价已发您邮箱，请查收。" }
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.reply.createdBy, 1);
    assert.equal(created.data.reply.createdByName, "管理员");
    const adminReplyId = created.data.reply.id;

    // 快捷回复是每个人自己的：别人（包括管理员）建的看不到
    const agentList = await apiRequest(base, "/api/canned-replies", { cookie: agent1Cookie });
    assert.equal(agentList.response.status, 200);
    assert.ok(!agentList.data.items.some(reply => reply.id === adminReplyId));

    const forbiddenEdit = await apiRequest(base, `/api/canned-replies/${adminReplyId}`, {
      method: "PATCH",
      cookie: agent1Cookie,
      body: { title: "被改掉" }
    });
    assert.equal(forbiddenEdit.response.status, 403);

    const adminEdit = await apiRequest(base, `/api/canned-replies/${adminReplyId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { content: "您好，企业版报价单已发送，请查收附件。" }
    });
    assert.equal(adminEdit.response.status, 200);
    assert.equal(adminEdit.data.reply.content, "您好，企业版报价单已发送，请查收附件。");

    const ownCreated = await apiRequest(base, "/api/canned-replies", {
      method: "POST",
      cookie: agent1Cookie,
      body: { title: "稍等", content: "收到，我马上帮您确认。" }
    });
    assert.equal(ownCreated.response.status, 201);
    const ownId = ownCreated.data.reply.id;

    const ownEdit = await apiRequest(base, `/api/canned-replies/${ownId}`, {
      method: "PATCH",
      cookie: agent1Cookie,
      body: { title: "稍等一下" }
    });
    assert.equal(ownEdit.response.status, 200);
    assert.equal(ownEdit.data.reply.title, "稍等一下");

    const forbiddenDelete = await apiRequest(base, `/api/canned-replies/${adminReplyId}`, {
      method: "DELETE",
      cookie: agent1Cookie
    });
    assert.equal(forbiddenDelete.response.status, 403);

    const adminDelete = await apiRequest(base, `/api/canned-replies/${adminReplyId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(adminDelete.response.status, 200);

    const invalid = await apiRequest(base, "/api/canned-replies", {
      method: "POST",
      cookie: adminCookie,
      body: { title: "", content: "" }
    });
    assert.equal(invalid.response.status, 400);

    const tooLong = await apiRequest(base, "/api/canned-replies", {
      method: "POST",
      cookie: adminCookie,
      body: { title: "x".repeat(41), content: "ok" }
    });
    assert.equal(tooLong.response.status, 400);
  });

  await t.test("canned replies are per-user and keep a custom order", async () => {
    const create = (cookie, title) => apiRequest(base, "/api/canned-replies", {
      method: "POST",
      cookie,
      body: { title, content: `${title} 的内容` }
    });

    const first = await create(agent1Cookie, "第一条");
    const second = await create(agent1Cookie, "第二条");
    const third = await create(agent1Cookie, "第三条");

    // 新建的排在自己列表末尾，顺序就是创建顺序
    const own = await apiRequest(base, "/api/canned-replies", { cookie: agent1Cookie });
    const ownIds = own.data.items.map(reply => reply.id);
    const created = [first.data.reply.id, second.data.reply.id, third.data.reply.id];
    assert.deepEqual(ownIds.slice(-3), created);

    // 整表倒序，重排后列表和重新拉取都按新顺序
    const reversed = ownIds.slice().reverse();
    const reordered = await apiRequest(base, "/api/canned-replies/order", {
      method: "PUT",
      cookie: agent1Cookie,
      body: { ids: reversed }
    });
    assert.equal(reordered.response.status, 200);
    assert.deepEqual(reordered.data.items.map(reply => reply.id), reversed);

    const afterReload = await apiRequest(base, "/api/canned-replies", { cookie: agent1Cookie });
    assert.deepEqual(afterReload.data.items.map(reply => reply.id), reversed);

    // 别人（管理员）看不到，也不能重排
    const adminView = await apiRequest(base, "/api/canned-replies", { cookie: adminCookie });
    assert.ok(!adminView.data.items.some(reply => reply.id === first.data.reply.id));
    const foreignOrder = await apiRequest(base, "/api/canned-replies/order", {
      method: "PUT",
      cookie: adminCookie,
      body: { ids: [first.data.reply.id] }
    });
    assert.equal(foreignOrder.response.status, 400);

    // 漏项、重复、乱填都要拒绝
    const missing = await apiRequest(base, "/api/canned-replies/order", {
      method: "PUT",
      cookie: agent1Cookie,
      body: { ids: reversed.slice(0, -1) }
    });
    assert.equal(missing.response.status, 400);
    const duplicated = await apiRequest(base, "/api/canned-replies/order", {
      method: "PUT",
      cookie: agent1Cookie,
      body: { ids: [reversed[0], ...reversed.slice(0, -1)] }
    });
    assert.equal(duplicated.response.status, 400);
  });

  await t.test("stats returns range, message totals and agent workload", async () => {
    const result = await apiRequest(base, "/api/stats?days=7", { cookie: adminCookie });
    assert.equal(result.response.status, 200);
    assert.equal(result.data.stats.rangeDays, 7);
    assert.equal(result.data.stats.daily.length, 7);
    assert.equal(result.data.stats.totals.conversations, 1);
    assert.equal(result.data.stats.totals.messagesIn, 3);
    assert.equal(result.data.stats.totals.messagesOut, 3);
    assert.equal(result.data.stats.totals.newConversations, 1);
    assert.equal(result.data.stats.totals.assigned, 1);
    assert.equal(result.data.stats.totals.newAssigned, 1);
    const agent = result.data.stats.agents.find(item => item.username === "agent1");
    assert.ok(agent);
    assert.equal(agent.newConversations, 1);
    assert.equal(agent.newAssigned, 1);
    assert.equal(agent.assigned, 1);
    assert.equal(agent.outbound, 3, "文本回复 + 文档 + 图片都是客服一发的");
    assert.equal(result.data.stats.agents.some(item => item.username === "viewer"), false);

    const csv = await fetch(base + "/api/stats/export.csv?days=7", {
      headers: { cookie: adminCookie }
    });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type") || "", /text\/csv/);
    const csvText = await csv.text();
    assert.match(csvText, /客服/);
    assert.match(csvText, /平均首响/);
  });

  await t.test("stats screen returns dashboard payload", async () => {
    const result = await apiRequest(base, "/api/stats/screen", { cookie: adminCookie });
    assert.equal(result.response.status, 200);
    const data = result.data;
    assert.ok(data.leads.all.total >= 1);
    assert.equal(data.leads.all.total, data.leads.all.valid + data.leads.all.duplicate);
    assert.ok(data.leads.today.total <= data.leads.all.total);
    assert.equal(data.features.length, 5);
    assert.equal(data.accounts.total, data.rows.length);
    assert.equal(data.accounts.online + data.accounts.offline, data.accounts.total);
    assert.equal(data.conversations.today, 1);
    assert.equal(typeof data.dayStartHour, "number");
    for (const row of data.rows) {
      assert.equal(typeof row.online, "boolean");
      assert.equal(row.leadsTotal, row.leadsToday + (row.leadsTotal - row.leadsToday));
      assert.ok(row.duplicateTotal >= row.duplicateToday);
    }

    const viewer = await apiRequest(base, "/api/stats/screen", { cookie: viewerCookie });
    assert.equal(viewer.response.status, 200);
    assert.ok(viewer.data.leads.all.total >= 1);
    assert.equal(viewer.data.role, "viewer");
    assert.equal(viewer.data.invite, null, "统计员不能拿到邀请码");
  });

  await t.test("viewer sees own group accounts for promotion", async () => {
    const viewerRow = db.prepare("SELECT id, group_id FROM users WHERE username = 'viewer'").get();
    const stamp = new Date().toISOString();
    const group = db.prepare(
      "INSERT INTO groups (name, created_at, updated_at) VALUES ('推广测试组', ?, ?)"
    ).run(stamp, stamp);
    const groupId = Number(group.lastInsertRowid);
    db.prepare("UPDATE users SET group_id = ? WHERE id = ?").run(groupId, viewerRow.id);
    const inserted = db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, group_id, label, session_path, credentials_json, created_at, updated_at)
       VALUES ('telegram_user', 1, ?, '@promo_iso', ?, '{}', ?, ?)`
    ).run(groupId, path.join(tempDir, "promo"), stamp, stamp);
    // Facebook 号没有 @用户名，只有主页昵称和数字 id
    const fbInserted = db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, group_id, label, session_path, credentials_json,
          external_id, display_name, created_at, updated_at)
       VALUES ('facebook', 1, ?, 'Facebook 账号', ?, '{}', '100012345678901', 'Emily Carter', ?, ?)`
    ).run(groupId, path.join(tempDir, "promo-fb"), stamp, stamp);

    const result = await apiRequest(base, "/api/stats/screen", { cookie: viewerCookie });
    assert.equal(result.response.status, 200);
    const rows = result.data.rows;
    assert.ok(rows.length >= 1, "本组挂的号要出现在推广列表里");
    assert.equal(rows.every(row => row.groupName === "推广测试组"), true, "只返回本组的号");
    const row = rows.find(entry => entry.id === Number(inserted.lastInsertRowid));
    assert.ok(row, "新挂的号要出现在列表里");
    assert.equal(row.username, "@promo_iso");
    assert.equal(row.leadsToday, 0);
    assert.equal(row.duplicateToday, 0);
    assert.equal("sessionPath" in row, false, "不能把登录凭据带给统计员");
    assert.equal("credentials" in row, false);
    assert.equal(row.promoteUrl, "https://t.me/promo_iso", "统计员能直接拿到加号链接");
    assert.equal(result.data.accounts.total, rows.length);

    const fbRow = rows.find(entry => entry.id === Number(fbInserted.lastInsertRowid));
    assert.ok(fbRow, "Facebook 号也要出现在统计员的列表里");
    assert.equal(fbRow.username, "Emily Carter", "FB 没有 @用户名时用主页昵称占位，不能只剩一条横线");
    assert.equal(fbRow.nickname, "Emily Carter");
    assert.equal(
      fbRow.promoteUrl,
      "https://www.facebook.com/profile.php?id=100012345678901",
      "FB 号要给出主页链接，统计员才推广得出去"
    );

    // 连昵称都没抓到的 FB 号：账号列要退成可复制的主页地址，不能只显示备注
    const fbBare = db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, group_id, label, session_path, credentials_json,
          external_id, created_at, updated_at)
       VALUES ('facebook', 1, ?, 'Facebook 账号', ?, '{}', '61594910314508', ?, ?)`
    ).run(groupId, path.join(tempDir, "promo-fb-bare"), stamp, stamp);
    const bareRows = (await apiRequest(base, "/api/stats/screen", { cookie: viewerCookie })).data.rows;
    const bareRow = bareRows.find(entry => entry.id === Number(fbBare.lastInsertRowid));
    assert.ok(bareRow, "没有昵称的 FB 号也要出现在列表里");
    assert.equal(bareRow.username, "facebook.com/profile.php?id=61594910314508", "没昵称就给可复制的主页地址");
    assert.equal(bareRow.promoteUrl, "https://www.facebook.com/profile.php?id=61594910314508");

    // 每个号一条落地页：地址不可猜、重复拿不变、客户打开能看到二维码和加好友链接
    assert.match(bareRow.landingUrl, /\/a\/[0-9a-f]{10}$/, "统计员要拿到落地页地址");
    const landingPath = bareRow.landingUrl.replace(/^https?:\/\/[^/]+/, "");
    const landingPage = await fetch(base + landingPath);
    assert.equal(landingPage.status, 200);
    const landingHtml = await landingPage.text();
    assert.match(landingHtml, /profile\.php\?id=61594910314508/, "落地页里要有加好友链接");
    assert.match(landingHtml, /data:image\/png;base64,/, "落地页里要有二维码");

    const landingAgain = await apiRequest(base, `/api/accounts/${fbBare.lastInsertRowid}/landing`, { cookie: viewerCookie });
    assert.equal(landingAgain.response.status, 200);
    assert.equal(landingAgain.data.url, bareRow.landingUrl, "同一个号每次拿到同一条落地页");
    assert.equal(
      (await fetch(base + "/a/0000000000")).status,
      404,
      "猜不到别的号的落地页"
    );

    db.prepare("DELETE FROM channel_accounts WHERE id IN (?, ?, ?)")
      .run(inserted.lastInsertRowid, fbInserted.lastInsertRowid, fbBare.lastInsertRowid);
    db.prepare("UPDATE users SET group_id = NULL WHERE id = ?").run(viewerRow.id);
    db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
  });

  await t.test("super admin creates a group leader who then adds a viewer", async () => {
    const groupRes = await apiRequest(base, "/api/groups", {
      method: "POST",
      cookie: adminCookie,
      body: { name: "新组长组" }
    });
    assert.equal(groupRes.response.status, 201, JSON.stringify(groupRes.data));
    const groupId = groupRes.data.group.id;

    const leaderRes = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: {
        username: "leader_new",
        displayName: "新组长",
        password: "leader-pass-1",
        role: "admin",
        groupId
      }
    });
    assert.equal(leaderRes.response.status, 201, JSON.stringify(leaderRes.data));
    assert.equal(leaderRes.data.user.role, "admin");
    assert.equal(leaderRes.data.user.groupId, groupId);

    const groups = await apiRequest(base, "/api/groups", { cookie: adminCookie });
    const created = groups.data.groups.find(group => group.id === groupId);
    assert.equal(created.leaderId, leaderRes.data.user.id, "建组长时要一并设为该组组长");

    const leaderCookie = await login(base, "leader_new", "leader-pass-1");
    const viewerRes = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: leaderCookie,
      body: {
        username: "viewer_new",
        displayName: "新统计员",
        password: "viewer-pass-1",
        role: "viewer"
      }
    });
    assert.equal(viewerRes.response.status, 201, JSON.stringify(viewerRes.data));
    assert.equal(viewerRes.data.user.role, "viewer");
    assert.equal(viewerRes.data.user.groupId, groupId, "组长建的统计员要落在本组");

    const newViewerCookie = await login(base, "viewer_new", "viewer-pass-1");
    const screen = await apiRequest(base, "/api/stats/screen", { cookie: newViewerCookie });
    assert.equal(screen.response.status, 200);
    assert.equal(screen.data.role, "viewer");
    assert.equal(screen.data.invite, null);
    assert.equal(screen.data.groupName, "新组长组");

    for (const userId of [viewerRes.data.user.id, leaderRes.data.user.id]) {
      const removed = await apiRequest(base, `/api/users/${userId}`, { method: "DELETE", cookie: adminCookie });
      assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
    }
    const groupRemoved = await apiRequest(base, `/api/groups/${groupId}`, {
      method: "DELETE",
      cookie: adminCookie,
      body: { name: "新组长组" }
    });
    assert.equal(groupRemoved.response.status, 200, JSON.stringify(groupRemoved.data));
  });

  await t.test("contact qr renders an image when the field holds a link", async () => {
    const saved = await apiRequest(base, "/api/admin/contact", {
      method: "PUT",
      cookie: adminCookie,
      body: { enabled: true, telegram: "@demo", wechat: "", note: "", qr: "https://t.me/demo_contact" }
    });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.contact.qrText, "https://t.me/demo_contact");
    assert.match(saved.data.contact.qrImage, /^\/api\/site\/contact\/qr\.png\?v=[0-9a-f]{10}$/);

    const png = await fetch(base + saved.data.contact.qrImage);
    assert.equal(png.status, 200);
    assert.equal(png.headers.get("content-type"), "image/png");
    const bytes = Buffer.from(await png.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "要返回 PNG");

    const imageSaved = await apiRequest(base, "/api/admin/contact", {
      method: "PUT",
      cookie: adminCookie,
      body: { enabled: true, telegram: "@demo", qr: "/uploads/qr.png" }
    });
    assert.equal(imageSaved.data.contact.qrImage, "/uploads/qr.png");
    assert.equal(imageSaved.data.contact.qrText, "");

    const publicContact = await apiRequest(base, "/api/site/contact");
    assert.equal(publicContact.response.status, 200);
    assert.equal(publicContact.data.contact.qrImage, "/uploads/qr.png");

    await apiRequest(base, "/api/admin/contact", {
      method: "PUT",
      cookie: adminCookie,
      body: { enabled: true, telegram: "", wechat: "", note: "", qr: "" }
    });
  });

  await t.test("viewer role can only read statistics", async () => {
    const stats = await apiRequest(base, "/api/stats?days=7", { cookie: viewerCookie });
    assert.equal(stats.response.status, 200);
    assert.equal(stats.data.stats.totals.conversations, 1);

    const viewerCsv = await fetch(base + "/api/stats/export.csv?days=7", {
      headers: { cookie: viewerCookie }
    });
    assert.equal(viewerCsv.status, 200);
    assert.match(await viewerCsv.text(), /客服/);

    for (const path of [
      "/api/conversations?scope=all&status=all",
      "/api/users",
      "/api/canned-replies",
      "/api/events"
    ]) {
      const denied = await apiRequest(base, path, { cookie: viewerCookie });
      assert.equal(denied.response.status, 403, path);
    }

    const assign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: viewerCookie,
      body: { assigneeId: viewerId }
    });
    assert.equal(assign.response.status, 403);

    const viewerAsAssignee = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: viewerId }
    });
    assert.equal(viewerAsAssignee.response.status, 400);
  });

  await t.test("viewer cannot read share cards (no account links or QR)", async () => {
    const anon = await apiRequest(base, "/api/share-cards");
    assert.equal(anon.response.status, 401);

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const created = await fetch(base + "/api/admin/share-cards", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "image/png",
        "x-channel": "telegram"
      },
      body: png
    });
    const createdData = await created.json();
    assert.equal(created.status, 201, JSON.stringify(createdData));
    const card = createdData.card;

    const list = await apiRequest(base, "/api/share-cards", { cookie: viewerCookie });
    assert.equal(list.response.status, 403, "统计员不能看到管理员绑定的聊天账号");

    const qr = await apiRequest(base, `/api/share-cards/${card.id}/qr`, { cookie: viewerCookie });
    assert.equal(qr.response.status, 403, "统计员不能拿到账号二维码");

    const adminList = await apiRequest(base, "/api/share-cards", { cookie: adminCookie });
    assert.equal(adminList.response.status, 200);
    assert.equal(adminList.data.cards.some(entry => entry.id === card.id), true);

    const createDenied = await fetch(base + "/api/admin/share-cards", {
      method: "POST",
      headers: {
        cookie: viewerCookie,
        "content-type": "image/png",
        "x-channel": "telegram"
      },
      body: png
    });
    assert.equal(createDenied.status, 403);

    const deleteDenied = await apiRequest(base, `/api/admin/share-cards/${card.id}`, {
      method: "DELETE",
      cookie: viewerCookie
    });
    assert.equal(deleteDenied.response.status, 403);

    const cleanup = await apiRequest(base, `/api/admin/share-cards/${card.id}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(cleanup.response.status, 200);
  });

  await t.test("deactivating an agent releases assigned conversations", async () => {
    const assign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: agent2Id }
    });
    assert.equal(assign.response.status, 200);

    const deactivate = await apiRequest(base, `/api/users/${agent2Id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { active: false }
    });
    assert.equal(deactivate.response.status, 200);

    const conversation = await apiRequest(base, `/api/conversations/${conversationId}`, {
      cookie: adminCookie
    });
    assert.equal(conversation.response.status, 200);
    assert.equal(conversation.data.conversation.assigneeId, null);
  });

  await t.test("unassigned conversations stay hidden until an admin assigns them", async () => {
    const list = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent1Cookie
    });
    assert.equal(list.response.status, 200);
    assert.equal(list.data.total, 0);
    assert.equal(list.data.items.length, 0);
    assert.equal(list.data.counts.unassigned, 0);

    const detail = await apiRequest(base, `/api/conversations/${conversationId}`, {
      cookie: agent1Cookie
    });
    assert.equal(detail.response.status, 404);

    const me = await apiRequest(base, "/api/auth/me", { cookie: agent1Cookie });
    const claim = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: agent1Cookie,
      body: { assigneeId: me.data.user.id }
    });
    assert.equal(claim.response.status, 404);

    const assign = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: me.data.user.id }
    });
    assert.equal(assign.response.status, 200);

    const visible = await apiRequest(base, "/api/conversations?scope=all&status=all", {
      cookie: agent1Cookie
    });
    assert.equal(visible.data.total, 1);
  });

  await t.test("auth, CSRF and role checks", async () => {
    const anonymous = await apiRequest(base, "/api/conversations?scope=all&status=all");
    assert.equal(anonymous.response.status, 401);

    const forbidden = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: agent1Cookie,
      body: { username: "agent3", displayName: "客服三", password: "agent-pass-3" }
    });
    assert.equal(forbidden.response.status, 403);

    const csrf = await apiRequest(base, "/api/auth/login", {
      method: "POST",
      origin: "https://evil.example",
      body: { username: "admin", password: "admin-pass-123" }
    });
    assert.equal(csrf.response.status, 403);

    const sameOrigin = await apiRequest(base, "/api/auth/login", {
      method: "POST",
      origin: base,
      body: { username: "admin", password: "admin-pass-123" }
    });
    assert.equal(sameOrigin.response.status, 200);
  });

  await t.test("last admin cannot be removed or demoted", async () => {
    const me = await apiRequest(base, "/api/auth/me", { cookie: adminCookie });
    const deactivate = await apiRequest(base, `/api/users/${me.data.user.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { active: false }
    });
    assert.equal(deactivate.response.status, 400);

    const demote = await apiRequest(base, `/api/users/${me.data.user.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { role: "agent" }
    });
    assert.equal(demote.response.status, 400);
  });

  await t.test("admin can delete an employee account and release assignments", async () => {
    const me = await apiRequest(base, "/api/auth/me", { cookie: adminCookie });
    const selfDelete = await apiRequest(base, `/api/users/${me.data.user.id}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(selfDelete.response.status, 400);

    const created = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "delete-me", displayName: "待删除客服", password: "delete-pass-1", role: "agent" }
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const userId = created.data.user.id;
    const userCookie = await login(base, "delete-me", "delete-pass-1");

    const forbidden = await apiRequest(base, `/api/users/${userId}`, {
      method: "DELETE",
      cookie: agent1Cookie
    });
    assert.equal(forbidden.response.status, 403);

    const assigned = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { assigneeId: userId }
    });
    assert.equal(assigned.response.status, 200);

    const deleted = await apiRequest(base, `/api/users/${userId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
    assert.equal(deleted.data.unassignedConversations, 1);

    const conversation = await apiRequest(base, `/api/conversations/${conversationId}`, {
      cookie: adminCookie
    });
    assert.equal(conversation.response.status, 200);
    assert.equal(conversation.data.conversation.assigneeId, null);

    const loginAfterDelete = await apiRequest(base, "/api/auth/login", {
      method: "POST",
      body: { username: "delete-me", password: "delete-pass-1" }
    });
    assert.equal(loginAfterDelete.response.status, 401);

    const users = await apiRequest(base, "/api/users?includeInactive=1", { cookie: adminCookie });
    assert.equal(users.data.users.some(user => user.id === userId), false);
    const staleSession = await apiRequest(base, "/api/auth/me", { cookie: userCookie });
    assert.equal(staleSession.response.status, 401);
  });

  await t.test("deleting an employee with channel accounts is blocked", async () => {
    const created = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "account-holder", displayName: "带账号客服", password: "account-pass-1", role: "agent" }
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const userId = created.data.user.id;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, label, session_path, created_at, updated_at)
       VALUES ('telegram_user', ?, '旧个人号', ?, ?, ?)`
    ).run(userId, path.join(tempDir, "legacy-account"), now, now);

    const blocked = await apiRequest(base, `/api/users/${userId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(blocked.response.status, 409);

    db.prepare("DELETE FROM channel_accounts WHERE owner_id = ?").run(userId);
    const deleted = await apiRequest(base, `/api/users/${userId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
  });

  await t.test("admin can configure and clear Telegram token without exposing it", async () => {
    const forbidden = await apiRequest(base, "/api/admin/telegram", {
      cookie: agent1Cookie
    });
    assert.equal(forbidden.response.status, 403);

    const before = await apiRequest(base, "/api/admin/telegram", { cookie: adminCookie });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.telegram.configured, true);
    assert.equal(before.data.telegram.source, "environment");
    assert.equal(before.data.telegram.bot.username, "test_bot");

    const invalid = await apiRequest(base, "/api/admin/telegram", {
      method: "POST",
      cookie: adminCookie,
      body: { token: "BAD" }
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(telegram.configured, true);

    const saved = await apiRequest(base, "/api/admin/telegram", {
      method: "POST",
      cookie: adminCookie,
      body: { token: "NEWTOKEN" }
    });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.telegram.configured, true);
    assert.equal(saved.data.telegram.source, "database");
    assert.equal(saved.data.telegram.bot.username, "test_bot");
    assert.equal(JSON.stringify(saved.data).includes("NEWTOKEN"), false);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'telegram_bot_token'").get().value, "NEWTOKEN");

    const afterSave = await apiRequest(base, "/api/health");
    assert.equal(afterSave.data.telegramConfigured, true);

    const cleared = await apiRequest(base, "/api/admin/telegram", {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.data.telegram.configured, false);
    assert.equal(telegram.configured, false);
    assert.equal(telegram.running, false);

    const afterClear = await apiRequest(base, "/api/health");
    assert.equal(afterClear.data.telegramConfigured, false);

    const restored = await apiRequest(base, "/api/admin/telegram", {
      method: "POST",
      cookie: adminCookie,
      body: { token: "TEST" }
    });
    assert.equal(restored.response.status, 200);
    assert.equal(restored.data.telegram.configured, true);
    assert.equal(telegram.configured, true);
  });

  await t.test("only admins can delete a conversation and its messages", async () => {
    const forbidden = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "DELETE",
      cookie: agent1Cookie
    });
    assert.equal(forbidden.response.status, 403);
    assert.ok(db.prepare("SELECT id FROM conversations WHERE id = ?").get(conversationId));

    const deleted = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(deleted.response.status, 200, JSON.stringify(deleted.data));
    assert.equal(deleted.data.ok, true);
    assert.equal(deleted.data.conversation.id, conversationId);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS c FROM conversations WHERE id = ?").get(conversationId).c,
      0
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?").get(conversationId).c,
      0
    );
    assert.ok(db.prepare(
      "SELECT id FROM audit_logs WHERE action = 'conversation.deleted' AND target_id = ?"
    ).get(String(conversationId)));
    assert.ok(broadcastEvents.some(event =>
      event.type === "conversation.removed" && event.conversationId === conversationId
    ));

    const missing = await apiRequest(base, `/api/conversations/${conversationId}`, {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(missing.response.status, 404);
  });
});

test("broadcaster filters events by conversation assignee", () => {
  const logger = createLogger("error");
  const broadcaster = createBroadcaster(logger);
  const received = { admin: [], agent1: [], agent2: [] };
  const client = name => ({
    write(payload) { received[name].push(payload); },
    end() {}
  });
  const admin = client("admin");
  const agent1 = client("agent1");
  const agent2 = client("agent2");
  broadcaster.add(admin, { id: 1, role: "admin" });
  broadcaster.add(agent1, { id: 2, role: "agent" });
  broadcaster.add(agent2, { id: 3, role: "agent" });

  broadcaster.broadcast({
    type: "message.created",
    conversation: { id: 10, assigneeId: 2 },
    message: { id: 20 }
  });
  assert.equal(received.admin.length, 1);
  assert.equal(received.agent1.length, 1);
  assert.equal(received.agent2.length, 0);

  for (const key of Object.keys(received)) received[key].length = 0;
  broadcaster.broadcast({
    type: "message.created",
    conversation: { id: 10, assigneeId: null },
    message: { id: 21 }
  });
  assert.equal(received.admin.length, 1);
  assert.equal(received.agent1.length, 0);
  assert.equal(received.agent2.length, 0);

  for (const key of Object.keys(received)) received[key].length = 0;
  broadcaster.broadcastToAgents({ type: "conversation.removed", conversationId: 10 }, 3);
  assert.equal(received.admin.length, 0);
  assert.equal(received.agent1.length, 1);
  assert.equal(received.agent2.length, 0);

  for (const key of Object.keys(received)) received[key].length = 0;
  broadcaster.broadcast({ type: "conversation.removed", conversationId: 10 }, 3);
  assert.equal(received.admin.length, 0);
  assert.equal(received.agent1.length, 0);
  assert.equal(received.agent2.length, 1);

  broadcaster.close();
});

test("legacy databases migrate to viewer roles and assignment timestamps", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-legacy-"));
  const dbPath = path.join(tempDir, "legacy.db");
  const now = new Date().toISOString();
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('admin', 'agent')),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telegram_chat_id TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL DEFAULT 'telegram',
      chat_type TEXT NOT NULL DEFAULT 'private',
      title TEXT NOT NULL,
      username TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'closed')),
      assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      last_message_at TEXT,
      last_message_preview TEXT,
      last_message_direction TEXT,
      unread_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO users
      (id, username, display_name, password_hash, role, active, created_at, updated_at)
    VALUES (1, 'admin', '管理员', 'x', 'admin', 1, '${now}', '${now}');
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES ('legacy-token', 1, '${new Date(Date.now() + 86400000).toISOString()}', '${now}');
    INSERT INTO conversations
      (id, telegram_chat_id, title, assignee_id, last_message_at, created_at, updated_at)
    VALUES (1, '555', 'Alice', 1, '${now}', '${now}', '${now}');
  `);
  legacy.close();

  const db = openDatabase(dbPath);
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sessions").get().c, 1);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
       VALUES ('viewer', '统计员', 'x', 'viewer', 1, ?, ?)`
    ).run(now, now);
    assert.equal(db.prepare("SELECT role FROM users WHERE username = 'viewer'").get().role, "viewer");
    assert.equal(
      db.prepare("SELECT assigned_at FROM conversations WHERE id = 1").get().assigned_at,
      now
    );
    assert.match(
      db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql,
      /viewer/
    );
  } finally {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("WhatsApp Cloud API adapter", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-inbox-test-"));
  const mock = await startMockWhatsApp();
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "wa-admin-pass",
    adminDisplayName: "管理员",
    telegramToken: "",
    telegramApiBase: "http://127.0.0.1:1",
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
    whatsappToken: "WA_TEST",
    whatsappPhoneNumberId: "PHONE",
    whatsappVerifyToken: "verify-me",
    whatsappAppSecret: "app-secret",
    whatsappApiBase: mock.base,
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
  const telegram = createTelegramService({ db, config, logger, broadcaster });
  const whatsapp = createWhatsAppService({ db, config, logger, broadcaster });
  const app = createApp({ db, config, telegram, whatsapp, broadcaster, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    await new Promise(resolve => mock.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const health = await apiRequest(base, "/api/health");
  assert.equal(health.data.whatsappConfigured, true);

  const verify = await apiRequest(
    base,
    "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=challenge-123"
  );
  assert.equal(verify.response.status, 200);
  assert.equal(verify.data.raw, "challenge-123");

  const wrongVerify = await apiRequest(
    base,
    "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x"
  );
  assert.equal(wrongVerify.response.status, 403);

  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: "PHONE" },
          contacts: [{ wa_id: "8613800000000", profile: { name: "WA 客户" } }],
          messages: [{
            from: "8613800000000",
            id: "wamid.IN_1",
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: "text",
            text: { body: "你好 WhatsApp" }
          }]
        }
      }]
    }]
  };
  const raw = Buffer.from(JSON.stringify(payload));
  const signature = "sha256=" + crypto.createHmac("sha256", config.whatsappAppSecret).update(raw).digest("hex");
  const badWebhook = await fetch(base + "/webhook/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=bad" },
    body: raw
  });
  assert.equal(badWebhook.status, 403);

  const webhook = await fetch(base + "/webhook/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body: raw
  });
  assert.equal(webhook.status, 200);

  const adminCookie = await login(base, "admin", "wa-admin-pass");
  const list = await apiRequest(base, "/api/conversations?scope=all&status=all", { cookie: adminCookie });
  const conversation = list.data.items.find(item => item.channel === "whatsapp");
  assert.ok(conversation);
  assert.equal(conversation.title, "WA 客户");
  assert.equal(conversation.unreadCount, 1);

  // 会话归谁谁才能回话：先分配给管理员自己
  db.prepare("UPDATE conversations SET assignee_id = (SELECT id FROM users WHERE username = 'admin') WHERE id = ?")
    .run(conversation.id);

  const reply = await apiRequest(base, `/api/conversations/${conversation.id}/messages`, {
    method: "POST",
    cookie: adminCookie,
    body: { text: "收到，马上处理" }
  });
  assert.equal(reply.response.status, 201, JSON.stringify(reply.data));
  assert.equal(reply.data.message.type, "text");
  assert.equal(reply.data.message.deliveryStatus, "sent");
  assert.equal(mock.sent.length, 1);
  assert.equal(mock.sent[0].to, "8613800000000");
  assert.equal(mock.sent[0].text.body, "收到，马上处理");

  const statusPayload = {
    object: "whatsapp_business_account",
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: "PHONE" },
          statuses: [{
            id: "wamid.OUT_1",
            status: "read",
            timestamp: String(Math.floor(Date.now() / 1000)),
            recipient_id: "8613800000000"
          }]
        }
      }]
    }]
  };
  const statusRaw = Buffer.from(JSON.stringify(statusPayload));
  const statusSignature = "sha256=" + crypto
    .createHmac("sha256", config.whatsappAppSecret)
    .update(statusRaw)
    .digest("hex");
  const statusWebhook = await fetch(base + "/webhook/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": statusSignature },
    body: statusRaw
  });
  assert.equal(statusWebhook.status, 200);

  const messages = await apiRequest(
    base,
    `/api/conversations/${conversation.id}/messages`,
    { cookie: adminCookie }
  );
  const outbound = messages.data.messages.find(item => item.direction === "out");
  assert.equal(outbound.deliveryStatus, "read");
  assert.ok(outbound.deliveryUpdatedAt);

  const media = await fetch(base + `/api/conversations/${conversation.id}/media`, {
    method: "POST",
    headers: {
      cookie: adminCookie,
      "content-type": "application/octet-stream",
      "x-file-name": "test.txt"
    },
    body: Buffer.from("hello")
  });
  assert.equal(media.status, 400);

  await t.test("admin can configure and clear WhatsApp credentials without exposing secrets", async () => {
    const anonymous = await apiRequest(base, "/api/admin/whatsapp");
    assert.equal(anonymous.response.status, 401);

    const created = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "wa-agent", displayName: "WhatsApp 客服", password: "wa-agent-pass", role: "agent" }
    });
    assert.equal(created.response.status, 201);
    const agentCookie = await login(base, "wa-agent", "wa-agent-pass");
    const forbidden = await apiRequest(base, "/api/admin/whatsapp", { cookie: agentCookie });
    assert.equal(forbidden.response.status, 403);

    const before = await apiRequest(base, "/api/admin/whatsapp", { cookie: adminCookie });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.whatsapp.configured, true);
    assert.equal(before.data.whatsapp.source, "environment");
    assert.equal(before.data.whatsapp.phoneNumberId, "PHONE");
    assert.equal(before.data.whatsapp.hasVerifyToken, true);
    assert.equal(before.data.whatsapp.hasAppSecret, true);
    assert.equal(before.data.whatsapp.info.verifiedName, "测试 WhatsApp");

    const invalid = await apiRequest(base, "/api/admin/whatsapp", {
      method: "POST",
      cookie: adminCookie,
      body: { token: "WA_NEW", phoneNumberId: "BADPHONE" }
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(whatsapp.configured, true);

    const saved = await apiRequest(base, "/api/admin/whatsapp", {
      method: "POST",
      cookie: adminCookie,
      body: {
        token: "WA_NEW",
        phoneNumberId: "PHONE",
        verifyToken: "new-verify",
        appSecret: "new-secret"
      }
    });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.whatsapp.configured, true);
    assert.equal(saved.data.whatsapp.source, "database");
    assert.equal(saved.data.whatsapp.hasVerifyToken, true);
    assert.equal(saved.data.whatsapp.hasAppSecret, true);
    assert.equal(saved.data.whatsapp.info.displayPhoneNumber, "+86 138 0000 0000");
    assert.equal(JSON.stringify(saved.data).includes("WA_NEW"), false);
    assert.equal(JSON.stringify(saved.data).includes("new-secret"), false);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'whatsapp_token'").get().value, "WA_NEW");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'whatsapp_app_secret'").get().value, "new-secret");

    const preserved = await apiRequest(base, "/api/admin/whatsapp", {
      method: "POST",
      cookie: adminCookie,
      body: { phoneNumberId: "PHONE" }
    });
    assert.equal(preserved.response.status, 200);
    assert.equal(preserved.data.whatsapp.hasVerifyToken, true);
    assert.equal(preserved.data.whatsapp.hasAppSecret, true);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'whatsapp_token'").get().value, "WA_NEW");

    const verifyNew = await apiRequest(
      base,
      "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=new-verify&hub.challenge=new-challenge"
    );
    assert.equal(verifyNew.response.status, 200);
    assert.equal(verifyNew.data.raw, "new-challenge");

    const verifyOld = await apiRequest(
      base,
      "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=x"
    );
    assert.equal(verifyOld.response.status, 403);

    const cleared = await apiRequest(base, "/api/admin/whatsapp", {
      method: "DELETE",
      cookie: adminCookie
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.data.whatsapp.configured, false);
    assert.equal(whatsapp.configured, false);

    const afterClear = await apiRequest(base, "/api/health");
    assert.equal(afterClear.data.whatsappConfigured, false);

    const webhookAfterClear = await apiRequest(
      base,
      "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=new-verify&hub.challenge=x"
    );
    assert.equal(webhookAfterClear.response.status, 503);

    const restored = await apiRequest(base, "/api/admin/whatsapp", {
      method: "POST",
      cookie: adminCookie,
      body: {
        token: "WA_TEST",
        phoneNumberId: "PHONE",
        verifyToken: "verify-me",
        appSecret: "app-secret"
      }
    });
    assert.equal(restored.response.status, 200);
    assert.equal(restored.data.whatsapp.configured, true);
    assert.equal(whatsapp.configured, true);
  });

  await t.test("super admin can wipe all conversations with one call", async () => {
    const now = new Date().toISOString();
    const insertConv = (chatKey, title) => Number(db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at, last_message_at)
       VALUES (?, 'telegram', ?, ?, ?, ?)`
    ).run(chatKey, title, now, now, now).lastInsertRowid);
    const first = insertConv("wipe-1", "一键清空一");
    const second = insertConv("wipe-2", "一键清空二");
    db.prepare("INSERT INTO messages (conversation_id, direction, sender_name, body, created_at) VALUES (?, 'in', '客户', ?, ?)").run(first, "清空前的消息", now);
    const total = db.prepare("SELECT COUNT(*) c FROM conversations").get().c;

    // 普通客服、组长都不能一键清空
    const agentRes = await apiRequest(base, "/api/users", {
      method: "POST",
      cookie: adminCookie,
      body: { username: "wipe_agent", displayName: "清空测试客服", password: "wipe-agent-pass", role: "agent" }
    });
    assert.equal(agentRes.response.status, 201, JSON.stringify(agentRes.data));
    const agentCookie = await login(base, "wipe_agent", "wipe-agent-pass");
    const denied = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: agentCookie, body: { all: true }
    });
    assert.equal(denied.response.status, 403, JSON.stringify(denied.data));
    assert.ok(db.prepare("SELECT COUNT(*) c FROM conversations").get().c > 0, "没权限的人删不动");
    await apiRequest(base, `/api/users/${agentRes.data.user.id}`, { method: "DELETE", cookie: adminCookie });

    const wiped = await apiRequest(base, "/api/conversations/bulk-delete", {
      method: "POST", cookie: adminCookie, body: { all: true }
    });
    assert.equal(wiped.response.status, 200, JSON.stringify(wiped.data));
    assert.equal(wiped.data.deleted, total, "全部会话都被删掉");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations").get().c, 0, "会话表清空");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM messages").get().c, 0, "消息跟着级联清空");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM messages WHERE conversation_id IN (?, ?)").get(first, second).c, 0);

    const auditRow = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action = 'conversation.deleted'").get();
    assert.ok(auditRow.c >= 2, "每条删除都留了审计");
  });
});


test("Google translation detects language and translates replies", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "translate-inbox-test-"));
  const telegramMock = await startMockTelegram();
  const translateMock = await startMockTranslate();
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "translate-admin-pass",
    adminDisplayName: "管理员",
    telegramToken: "TEST",
    telegramApiBase: telegramMock.base,
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    maxMessageLength: 4096,
    logLevel: "error",
    googleTranslateApiKey: "",
    googleTranslateApiBase: translateMock.base,
    googleTranslateWebApiBase: translateMock.base,
    googleTranslateWebMainApiBase: translateMock.base,
    googleTranslateChromeApiBase: translateMock.base,
    myMemoryApiBase: translateMock.base,
    translateProvider: "google",
    translateTarget: "zh-CN"
  };

  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const broadcaster = createBroadcaster(logger);
  const translate = createTranslateService({ db, config, logger });
  const telegram = createTelegramService({ db, config, logger, broadcaster, translate });
  const app = createApp({ db, config, telegram, broadcaster, logger, translate });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await telegram.stop();
    broadcaster.close();
    db.close();
    await new Promise(resolve => telegramMock.server.close(resolve));
    await new Promise(resolve => translateMock.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const adminCookie = await login(base, "admin", "translate-admin-pass");
  const before = await apiRequest(base, "/api/admin/translate", { cookie: adminCookie });
  assert.equal(before.response.status, 200);
  assert.equal(before.data.translate.configured, false);

  const saved = await apiRequest(base, "/api/admin/translate", {
    method: "POST",
    cookie: adminCookie,
    body: { apiKey: "TEST_TRANSLATE_KEY" }
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.translate.configured, true);
  assert.equal(saved.data.translate.source, "database");
  assert.equal(JSON.stringify(saved.data).includes("TEST_TRANSLATE_KEY"), false);

  const now = Math.floor(Date.now() / 1000);
  await telegram.ingestUpdate({
    message: {
      message_id: 501,
      date: now,
      chat: { id: 99001, type: "private", username: "alice" },
      from: { id: 99001, first_name: "Alice", username: "alice" },
      text: "Hello, how can I help?"
    }
  });

  const list = await apiRequest(base, "/api/conversations?scope=all&status=all", { cookie: adminCookie });
  const conversation = list.data.items.find(item => item.chatId === "99001");
  assert.ok(conversation);
  assert.equal(conversation.detectedLanguage, "en");

  const messages = await apiRequest(base, `/api/conversations/${conversation.id}/messages`, { cookie: adminCookie });
  assert.equal(messages.data.messages.length, 1);
  assert.equal(messages.data.messages[0].language, "en");
  assert.equal(messages.data.messages[0].translatedBody, "你好");
  assert.equal(messages.data.messages[0].translationLanguage, "zh-CN");

  // 会话归谁谁才能回话：先分配给管理员自己
  db.prepare("UPDATE conversations SET assignee_id = (SELECT id FROM users WHERE username = 'admin') WHERE id = ?")
    .run(conversation.id);

  const reply = await apiRequest(base, `/api/conversations/${conversation.id}/messages`, {
    method: "POST",
    cookie: adminCookie,
    body: { text: "你好，请问需要什么帮助？", targetLanguage: "en" }
  });
  assert.equal(reply.response.status, 201, JSON.stringify(reply.data));
  assert.equal(telegramMock.sent.at(-1).text, "Hello");
  assert.equal(reply.data.message.body, "Hello");
  assert.equal(reply.data.message.language, "en");
  assert.equal(reply.data.message.meta.translated, true);
  assert.equal(reply.data.message.meta.originalText, "你好，请问需要什么帮助？");

  const follow = await apiRequest(base, `/api/conversations/${conversation.id}/messages`, {
    method: "POST",
    cookie: adminCookie,
    body: { text: "你好", targetLanguage: "auto" }
  });
  assert.equal(follow.response.status, 201, JSON.stringify(follow.data));
  assert.equal(telegramMock.sent.at(-1).text, "Hello");

  // 图文一起发：附件说明也要按回复语言翻，别只翻纯文字
  const mediaReply = await fetch(`${base}/api/conversations/${conversation.id}/media`, {
    method: "POST",
    headers: {
      cookie: adminCookie,
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent("price.png"),
      "x-file-type": "image/png",
      "x-caption": encodeURIComponent("你好，这是价格表"),
      "x-target-language": "en"
    },
    body: Buffer.from("fake-png")
  });
  assert.equal(mediaReply.status, 201);
  const mediaData = await mediaReply.json();
  assert.equal(mediaData.message.body, "Hello", "落库的是译文");
  assert.equal(mediaData.message.meta.translated, true);
  assert.equal(mediaData.message.meta.originalText, "你好，这是价格表");
  assert.equal(mediaData.message.meta.targetLanguage, "en");
  assert.match(telegramMock.mediaSent.at(-1).bodyText, /Hello/, "发给客户的说明也是译文");

  const mediaAuto = await fetch(`${base}/api/conversations/${conversation.id}/media`, {
    method: "POST",
    headers: {
      cookie: adminCookie,
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent("photo2.jpg"),
      "x-file-type": "image/jpeg",
      "x-caption": encodeURIComponent("你好")
    },
    body: Buffer.from("fake-jpg")
  });
  assert.equal(mediaAuto.status, 201);
  assert.equal((await mediaAuto.json()).message.body, "Hello", "跟随客户语言（auto）也翻");

  const cleared = await apiRequest(base, "/api/admin/translate", {
    method: "DELETE",
    cookie: adminCookie
  });
  assert.equal(cleared.response.status, 200);
  assert.equal(cleared.data.translate.configured, false);
  assert.equal(translate.configured(), false);

  // 没配翻译却指定了语言：附件直接拦住，别把中文原样发出去
  const noTranslate = await fetch(`${base}/api/conversations/${conversation.id}/media`, {
    method: "POST",
    headers: {
      cookie: adminCookie,
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent("blocked.png"),
      "x-file-type": "image/png",
      "x-caption": encodeURIComponent("你好"),
      "x-target-language": "en"
    },
    body: Buffer.from("fake-png")
  });
  assert.equal(noTranslate.status, 503);
  assert.match((await noTranslate.json()).error, /翻译/);

  const webSaved = await apiRequest(base, "/api/admin/translate", {
    method: "POST",
    cookie: adminCookie,
    body: { provider: "google-web" }
  });
  assert.equal(webSaved.response.status, 200, JSON.stringify(webSaved.data));
  assert.equal(webSaved.data.translate.configured, true);
  assert.equal(webSaved.data.translate.provider, "google-web");
  assert.equal(webSaved.data.translate.keyConfigured, false);
  assert.equal(translate.configured(), true);

  const webInbound = await translate.translateInbound("Hello");
  assert.equal(webInbound.language, "en");
  assert.equal(webInbound.translatedBody, "你好");
  assert.equal(webInbound.translationLanguage, "zh-CN");

  const webOutbound = await translate.prepareOutbound("你好", "en");
  assert.equal(webOutbound.text, "Hello");
  assert.equal(webOutbound.meta.translated, true);

  for (const provider of ["google-web-main", "google-chrome", "mymemory"]) {
    const switched = await apiRequest(base, "/api/admin/translate", {
      method: "POST",
      cookie: adminCookie,
      body: { provider }
    });
    assert.equal(switched.response.status, 200, JSON.stringify(switched.data));
    assert.equal(switched.data.translate.provider, provider);
    assert.equal(switched.data.translate.configured, true);
    assert.equal(switched.data.translate.keyConfigured, false);
    assert.ok(switched.data.translate.providerLabel);

    const inbound = await translate.translateInbound("Hello");
    assert.equal(inbound.language, "en", provider);
    assert.equal(inbound.translatedBody, "你好", provider);
    const outbound = await translate.prepareOutbound("你好", "en");
    assert.equal(outbound.text, "Hello", provider);
    assert.equal(outbound.meta.translated, true, provider);
  }

  const providers = (await apiRequest(base, "/api/admin/translate", { cookie: adminCookie }))
    .data.translate.providers;
  assert.equal(providers.length, 5);
  assert.deepEqual(providers.map(item => item.code), [
    "google", "google-web", "google-web-main", "google-chrome", "mymemory"
  ]);
});


test("auto assignment respects capacity and stats track SLA", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "assign-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    autoAssign: false,
    autoAssignStrategy: "least_active",
    agentMaxActive: 0,
    slaFirstResponseMinutes: 15
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  t.after(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const now = new Date().toISOString();
  const insertUser = db.prepare(
    "INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at) VALUES (?, ?, 'x', 'agent', 1, ?, ?)"
  );
  const a1 = Number(insertUser.run("a1", "客服一", now, now).lastInsertRowid);
  const a2 = Number(insertUser.run("a2", "客服二", now, now).lastInsertRowid);
  const insertConversation = db.prepare(
    "INSERT INTO conversations (telegram_chat_id, title, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?)"
  );
  const c1 = Number(insertConversation.run("c1", "C1", now, now, now).lastInsertRowid);
  const c2 = Number(insertConversation.run("c2", "C2", new Date(Date.now() - 60 * 60000).toISOString(), now, now).lastInsertRowid);
  const c3 = Number(insertConversation.run("c3", "C3", now, now, now).lastInsertRowid);
  const c4 = Number(insertConversation.run("c4", "C4", now, now, now).lastInsertRowid);

  saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 5 });
  assert.equal(autoAssignConversation(db, c1, config).id, a1);
  assert.equal(autoAssignConversation(db, c2, config).id, a2);
  assert.equal(autoAssignConversation(db, c3, config).id, a1);
  assert.equal(autoAssignConversation(db, c4, config).id, a2);

  saveSettings(db, { enabled: true, strategy: "round_robin", maxActive: 1 });
  const c5 = Number(insertConversation.run("c5", "C5", now, now, now).lastInsertRowid);
  assert.equal(autoAssignConversation(db, c5, config), null);
  assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(c5).assignee_id, null);

  db.prepare("UPDATE conversations SET first_response_at = ?, resolved_at = ? WHERE id = ?").run(
    new Date(Date.now() + 2 * 60000).toISOString(),
    new Date(Date.now() + 10 * 60000).toISOString(),
    c1
  );

  const stats = getStats(db, 7, { slaFirstResponseMinutes: 15 });
  const agent1 = stats.agents.find(item => item.username === "a1");
  const agent2 = stats.agents.find(item => item.username === "a2");
  assert.equal(agent1.avgFirstResponseMinutes, 2);
  assert.equal(agent1.avgResolutionMinutes, 10);
  assert.equal(agent2.slaBreaches, 1);
  assert.equal(stats.totals.avgFirstResponseMinutes, 2);
  assert.equal(stats.totals.avgResolutionMinutes, 10);
  assert.equal(stats.totals.slaBreaches, 1);
});

test("AI auto reply respects permissions, suggestions and modes", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-inbox-test-"));
  const mockTelegram = await startMockTelegram();
  const mockAI = await startMockAI();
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
    telegramToken: "TEST",
    telegramApiBase: mockTelegram.base,
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    maxMessageLength: 4096,
    logLevel: "error",
    aiEnabled: true,
    aiApiKey: "test-ai-key",
    aiBaseUrl: mockAI.base,
    aiModel: "mock-model",
    aiDefaultMode: "auto",
    aiWorkStart: "09:00",
    aiWorkEnd: "18:00",
    aiWorkTimezone: "Asia/Shanghai",
    aiIncludeGroups: false,
    aiDelayMs: 5,
    aiTimeoutMs: 3000,
    aiMaxContext: 12
  };

  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const broadcaster = createBroadcaster(logger);
  const hooks = {};
  const telegram = createTelegramService({ db, config, logger, broadcaster, hooks });
  const ai = createAIService({
    db,
    config,
    logger,
    broadcaster,
    sendReply: (conversation, text, user, options) => telegram.sendReply(conversation, text, user, options)
  });
  hooks.onInbound = event => ai.handleInbound(event);
  const app = createApp({ db, config, telegram, broadcaster, logger, ai });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const now = Math.floor(Date.now() / 1000);

  t.after(async () => {
    ai.close();
    await new Promise(resolve => server.close(resolve));
    await telegram.stop();
    broadcaster.close();
    db.close();
    await new Promise(resolve => mockTelegram.server.close(resolve));
    await new Promise(resolve => mockAI.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const ingest = (chatId, messageId, text) => telegram.ingestUpdate({
    update_id: messageId,
    message: {
      message_id: messageId,
      date: now,
      chat: { id: chatId, type: "private", username: "customer" + chatId },
      from: { id: chatId, first_name: "客户" + chatId, username: "customer" + chatId },
      text
    }
  });

  const adminCookie = await login(base, "admin", "admin-pass-123");
  const created = await apiRequest(base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: {
      username: "aiagent",
      displayName: "客服一",
      password: "agent-pass-1",
      role: "agent",
      aiAllowed: true
    }
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.user.aiAllowed, true);
  const agentId = created.data.user.id;
  const agentCookie = await login(base, "aiagent", "agent-pass-1");

  const aiSettings = await apiRequest(base, "/api/admin/ai", { cookie: adminCookie });
  assert.equal(aiSettings.response.status, 200);
  assert.equal(aiSettings.data.ai.configured, true);
  assert.equal(aiSettings.data.ai.hasApiKey, true);
  assert.equal(Object.prototype.hasOwnProperty.call(aiSettings.data.ai, "apiKey"), false);

  const connection = await apiRequest(base, "/api/admin/ai/test", {
    method: "POST",
    cookie: adminCookie
  });
  assert.equal(connection.response.status, 200);
  assert.equal(connection.data.test.reply, "OK");

  const first = await ingest(9001, 1, "你好，我想咨询");
  await new Promise(resolve => setTimeout(resolve, 30));
  const conversationId = first.conversation.id;
  const assigned = await apiRequest(base, `/api/conversations/${conversationId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  assert.equal(assigned.response.status, 200);

  const before = await apiRequest(base, "/api/ai/preferences", { cookie: agentCookie });
  assert.equal(before.response.status, 200);
  assert.equal(before.data.ai.configured, true);
  assert.equal(before.data.ai.allowed, true);
  assert.equal(before.data.ai.enabled, false);
  assert.equal(before.data.ai.reason, "off");

  const enabled = await apiRequest(base, "/api/ai/preferences", {
    method: "PATCH",
    cookie: agentCookie,
    body: { enabled: true, mode: "auto" }
  });
  assert.equal(enabled.response.status, 200);
  assert.equal(enabled.data.ai.enabled, true);
  assert.equal(enabled.data.ai.mode, "auto");

  await ingest(9001, 2, "我想申请退款");
  await waitFor(() => mockTelegram.sent.length === 1);
  assert.equal(String(mockTelegram.sent[0].chat_id), "9001");
  assert.match(mockTelegram.sent[0].text, /退款/);

  const thread = await apiRequest(base, `/api/conversations/${conversationId}/messages`, {
    cookie: agentCookie
  });
  const inbound = thread.data.messages.find(message => message.direction === "in" && message.body === "我想申请退款");
  assert.equal(inbound.aiStatus, "replied");
  const outbound = thread.data.messages.find(message => message.direction === "out");
  assert.equal(outbound.senderName, "客服一");
  assert.equal(outbound.meta.via, "ai");
  assert.equal(outbound.meta.ai, true);

  saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 5 });
  const second = await ingest(9002, 3, "请问在吗");
  await new Promise(resolve => setTimeout(resolve, 30));
  const secondId = second.conversation.id;
  await apiRequest(base, `/api/conversations/${secondId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  const suggestMode = await apiRequest(base, "/api/ai/preferences", {
    method: "PATCH",
    cookie: agentCookie,
    body: { enabled: true, mode: "suggest" }
  });
  assert.equal(suggestMode.response.status, 200);
  const sentBeforeSuggestion = mockTelegram.sent.length;
  await ingest(9002, 4, "退款需要多久");
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(mockTelegram.sent.length, sentBeforeSuggestion);
  const suggestion = await apiRequest(base, `/api/conversations/${secondId}/ai-suggestion`, {
    cookie: agentCookie
  });
  assert.equal(suggestion.response.status, 200);
  assert.ok(suggestion.data.suggestion);
  assert.match(suggestion.data.suggestion.body, /退款/);
  const used = await apiRequest(
    base,
    `/api/conversations/${secondId}/ai-suggestion/${suggestion.data.suggestion.id}`,
    { method: "PATCH", cookie: agentCookie, body: { status: "used" } }
  );
  assert.equal(used.response.status, 200);
  const emptySuggestion = await apiRequest(base, `/api/conversations/${secondId}/ai-suggestion`, {
    cookie: agentCookie
  });
  assert.equal(emptySuggestion.data.suggestion, null);

  const third = await ingest(9003, 5, "第一次咨询");
  await new Promise(resolve => setTimeout(resolve, 30));
  const thirdId = third.conversation.id;
  await apiRequest(base, `/api/conversations/${thirdId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { assigneeId: agentId }
  });
  await apiRequest(base, "/api/ai/preferences", {
    method: "PATCH",
    cookie: agentCookie,
    body: { enabled: true, mode: "first" }
  });
  const sentBeforeFirst = mockTelegram.sent.length;
  await ingest(9003, 6, "第一次咨询，请回复");
  await waitFor(() => mockTelegram.sent.length === sentBeforeFirst + 1);
  await ingest(9003, 7, "第二次咨询，不应自动回复");
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(mockTelegram.sent.length, sentBeforeFirst + 1);

  const deniedUser = await apiRequest(base, "/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: {
      username: "noai",
      displayName: "无 AI 客服",
      password: "agent-pass-2",
      role: "agent"
    }
  });
  assert.equal(deniedUser.response.status, 201);
  assert.equal(deniedUser.data.user.aiAllowed, false);
  const deniedCookie = await login(base, "noai", "agent-pass-2");
  const denied = await apiRequest(base, "/api/ai/preferences", {
    method: "PATCH",
    cookie: deniedCookie,
    body: { enabled: true, mode: "auto" }
  });
  assert.equal(denied.response.status, 403);

  assert.equal(isAfterHours(
    { workStart: "09:00", workEnd: "18:00", workTimezone: "Asia/Shanghai" },
    new Date("2026-01-01T00:00:00Z")
  ), true);
  assert.equal(isAfterHours(
    { workStart: "09:00", workEnd: "18:00", workTimezone: "Asia/Shanghai" },
    new Date("2026-01-01T02:00:00Z")
  ), false);
});

test("AI supports keyless OpenAI-compatible endpoints", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-keyless-test-"));
  const mockAI = await startMockAI({ requireKey: false });
  const config = {
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    aiEnabled: true,
    aiApiKey: "",
    aiBaseUrl: mockAI.base,
    aiModel: "mock-model",
    aiDefaultMode: "auto",
    aiWorkStart: "09:00",
    aiWorkEnd: "18:00",
    aiWorkTimezone: "Asia/Shanghai",
    aiIncludeGroups: false,
    aiDelayMs: 5,
    aiTimeoutMs: 3000,
    aiMaxContext: 12
  };
  const db = openDatabase(config.dbPath);
  const ai = createAIService({ db, config, logger: createLogger("error") });

  t.after(async () => {
    ai.close();
    db.close();
    await new Promise(resolve => mockAI.server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const saved = ai.saveSettings({
    baseUrl: mockAI.base,
    apiKey: "",
    model: "mock-model",
    enabled: true
  });
  assert.equal(saved.configured, true);
  assert.equal(saved.keyless, true);
  assert.equal(saved.hasApiKey, false);
  assert.equal(saved.source, "keyless");

  const result = await ai.testConnection();
  assert.equal(result.reply, "OK");
  assert.equal(mockAI.calls.length, 1);
  assert.equal(mockAI.authHeaders[0], null);
});

test("AI free endpoint helpers detect keyless hosts and retry delays", () => {
  assert.equal(isPublicKeylessEndpoint("https://text.pollinations.ai/openai"), true);
  assert.equal(isPublicKeylessEndpoint("https://example.com/v1"), false);
  assert.equal(isKeylessEndpoint("http://127.0.0.1:11434/v1"), true);
  assert.equal(isKeylessEndpoint("https://api.openai.com/v1"), false);

  const response = (headers = {}) => ({ headers: { get: name => headers[name] ?? null } });
  assert.equal(retryDelayMs(response({ "retry-after": "2" }), null), 2000);
  assert.equal(retryDelayMs(response(), { error: { message: "Retry after 45s" } }), 45000);
});
