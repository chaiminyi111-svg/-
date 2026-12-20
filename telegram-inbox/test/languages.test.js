const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { LANGUAGES, languageLabel, normalizeLanguage } = require("../src/translate");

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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-langs-"));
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

test("马来语在翻译语言列表里，标签能显示中文", () => {
  const codes = LANGUAGES.map(item => item.code);
  assert.ok(codes.includes("ms"), "缺马来语");
  assert.equal(languageLabel("ms"), "马来语");
  assert.equal(languageLabel("MS"), "马来语");
  assert.equal(normalizeLanguage("ms"), "ms");
  // 线上出现过的客户语言都得有中文名，不能再显示成裸语言码
  for (const code of ["es", "en", "id", "ms", "ro"]) {
    assert.notEqual(languageLabel(code), code, `${code} 缺中文标签`);
  }
});

test("客服可以把会话回复语言设成马来语，翻译时用它", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const login = await request(ctx.base, "/api/auth/login", {
    method: "POST",
    body: { username: "root", password: "root-pass-123" }
  });
  const cookie = login.cookie;
  const now = new Date().toISOString();
  const id = Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, detected_language, created_at, updated_at)
     VALUES ('tg:ms', 'telegram', '客户', 'open', 'ms', ?, ?)`
  ).run(now, now).lastInsertRowid);

  const patched = await request(ctx.base, `/api/conversations/${id}`, {
    method: "PATCH",
    cookie,
    body: { replyLanguage: "ms" }
  });
  assert.equal(patched.response.status, 200, JSON.stringify(patched.data));
  assert.equal(patched.data.conversation.replyLanguage, "ms");
  assert.equal(patched.data.conversation.detectedLanguage, "ms");
});
