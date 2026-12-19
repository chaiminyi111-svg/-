const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { createTranslateService } = require("../src/translate");
const {
  isWeakLanguageSignal,
  nextConversationLanguage,
  recordConversationLanguage
} = require("../src/language");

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
    agentMaxActive: 5
  };
}

async function start() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-language-"));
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

function newConversation(ctx, chatId = "tg:lang-1") {
  const now = new Date().toISOString();
  return Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, 'telegram', '客户', 'open', ?, ?)`
  ).run(chatId, now, now).lastInsertRowid);
}

function languageOf(ctx, id) {
  return ctx.db.prepare("SELECT detected_language, reply_language FROM conversations WHERE id = ?").get(id);
}

test("OK / YES / 表情这类通用回复不算语言", () => {
  for (const text of ["OK", "ok", "YES", "yes, thanks", "👍👍", "12345", "https://example.com/a", "k", "Thx!"]) {
    assert.equal(isWeakLanguageSignal(text), true, `${text} 应该判为通用回复`);
  }
  for (const text of ["hola, necesito el precio", "Здравствуйте, сколько стоит?", "你好，我想问一下价格", "Buenos días señor"]) {
    assert.equal(isWeakLanguageSignal(text), false, `${text} 应该能代表母语`);
  }
});

test("客户语言只认第一句，后面回 OK 不会带偏", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const id = newConversation(ctx);

  assert.equal(recordConversationLanguage(ctx.db, id, "es", "Hola, quiero saber el precio del producto"), "es");
  assert.equal(languageOf(ctx, id).detected_language, "es");

  assert.equal(recordConversationLanguage(ctx.db, id, "en", "OK"), null);
  assert.equal(recordConversationLanguage(ctx.db, id, "en", "yes thanks"), null);
  assert.equal(languageOf(ctx, id).detected_language, "es", "通用回复不能改语言");

  // 中途换成整句英语也不自动改，只有客服手动改才生效
  assert.equal(recordConversationLanguage(ctx.db, id, "en", "hello I would like to order 20 pieces"), null);
  assert.equal(languageOf(ctx, id).detected_language, "es");
});

test("第一句是 OK 时不写语言，等第一句真正的母语", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const id = newConversation(ctx);

  assert.equal(recordConversationLanguage(ctx.db, id, "en", "OK"), null);
  assert.equal(languageOf(ctx, id).detected_language, null, "通用回复不该定调");

  assert.equal(recordConversationLanguage(ctx.db, id, "th", "สวัสดีครับ อยากสอบถามราคา"), "th");
  assert.equal(languageOf(ctx, id).detected_language, "th");
  assert.equal(nextConversationLanguage("th", "en", "ok"), null);
});

test("客服手动改语言会落库，并能改回跟随客户", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const cookie = await login(ctx.base, "root", "root-pass-123");
  const id = newConversation(ctx);
  recordConversationLanguage(ctx.db, id, "es", "Hola, quiero saber el precio");

  const changed = await request(ctx.base, `/api/conversations/${id}`, {
    method: "PATCH",
    cookie,
    body: { replyLanguage: "en" }
  });
  assert.equal(changed.response.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.conversation.replyLanguage, "en");
  assert.equal(changed.data.conversation.detectedLanguage, "es", "自动识别的语言留着，手动的是另一列");
  assert.equal(languageOf(ctx, id).reply_language, "en");

  // 手动指定之后，自动识别彻底不再改
  recordConversationLanguage(ctx.db, id, "th", "สวัสดีครับ อยากสอบถามราคา");
  assert.equal(languageOf(ctx, id).detected_language, "es");

  const cleared = await request(ctx.base, `/api/conversations/${id}`, {
    method: "PATCH",
    cookie,
    body: { replyLanguage: "" }
  });
  assert.equal(cleared.data.conversation.replyLanguage, null, "传空回到跟随客户");
  assert.equal(languageOf(ctx, id).reply_language, null);

  const bad = await request(ctx.base, `/api/conversations/${id}`, {
    method: "PATCH",
    cookie,
    body: { replyLanguage: "english please" }
  });
  assert.equal(bad.response.status, 400);
});

test("发消息时手动语言优先于自动识别", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const seen = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    seen.push({ url: String(url), body: JSON.parse(options.body || "{}") });
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { translations: [{ translatedText: "Hello", detectedSourceLanguage: "zh-CN" }] } })
    };
  };
  t.after(() => { global.fetch = originalFetch; });

  const service = createTranslateService({
    db: ctx.db,
    config: { googleTranslateApiKey: "test-key", translateProvider: "google" }
  });

  const auto = await service.prepareOutbound("你好，价格是 100", "auto", {
    detected_language: "es",
    reply_language: "en"
  });
  assert.equal(seen.at(-1).body.target, "en", "手动指定的语言优先");
  assert.equal(auto.language, "en");

  const fallback = await service.prepareOutbound("你好，价格是 100", "auto", { detected_language: "es" });
  assert.equal(seen.at(-1).body.target, "es", "没手动指定时用第一句识别的语言");
  assert.equal(fallback.language, "es");
});
