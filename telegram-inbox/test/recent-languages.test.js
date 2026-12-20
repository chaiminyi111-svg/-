const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { createTranslateService, LANGUAGES } = require("../src/translate");

function service() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-recent-lang-"));
  const db = openDatabase(path.join(dir, "test.db"));
  const translate = createTranslateService({
    db,
    config: { googleTranslateApiKey: "test-key", translateProvider: "google" }
  });
  return {
    db,
    translate,
    close() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function conversation(db, { chatId, replyLanguage = null }) {
  const now = new Date().toISOString();
  return Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, reply_language, created_at, updated_at)
     VALUES (?, 'telegram', '客户', 'open', ?, ?, ?)`
  ).run(chatId, replyLanguage, now, now).lastInsertRowid);
}

// 出站消息的目标语言实际记在 meta_json.targetLanguage，列留空（和线上数据一致）
function outbound(db, conversationId, targetLanguage, at) {
  db.prepare(
    `INSERT INTO messages (conversation_id, direction, sender_name, body, meta_json, created_at)
     VALUES (?, 'out', '客服', '你好', ?, ?)`
  ).run(conversationId, JSON.stringify({ via: "whatsapp_web", targetLanguage, translated: true }), at);
}

test("用过的语言排在前面，按次数排、次数一样看谁更近", () => {
  const ctx = service();
  const now = Date.now();
  const at = minutesAgo => new Date(now - minutesAgo * 60 * 1000).toISOString();
  const id = conversation(ctx.db, { chatId: "tg:recent-1" });

  outbound(ctx.db, id, "es", at(60));
  outbound(ctx.db, id, "es", at(50));
  outbound(ctx.db, id, "es", at(40));
  outbound(ctx.db, id, "ro", at(30));
  outbound(ctx.db, id, "ro", at(20));
  outbound(ctx.db, id, "th", at(5));
  conversation(ctx.db, { chatId: "tg:recent-2", replyLanguage: "id" });

  const recent = ctx.translate.status().recentLanguages;
  assert.deepEqual(recent, ["es", "ro", "id", "th"], "es 3 次、ro 2 次、id/th 各 1 次（id 更近）");
  ctx.close();
});

test("只统计认识的语言，最多 6 个", () => {
  const ctx = service();
  const id = conversation(ctx.db, { chatId: "tg:recent-3" });
  for (const code of ["es", "ro", "th", "id", "ms", "vi", "ja", "xx-unknown"]) {
    outbound(ctx.db, id, code, new Date().toISOString());
  }
  const recent = ctx.translate.status().recentLanguages;
  assert.equal(recent.length, 6);
  assert.ok(!recent.includes("xx-unknown"), "不认识的语言不该出现");
  ctx.close();
});

test("没用过任何语言时是空数组，不会把选择列表搞乱", () => {
  const ctx = service();
  assert.deepEqual(ctx.translate.status().recentLanguages, []);
  assert.equal(ctx.translate.status().languages.length, LANGUAGES.length, "完整语言表照旧返回");
  ctx.close();
});

test("前端排序函数把用过的语言提到最前，其余保持原顺序", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = source.indexOf("function orderedLanguages(");
  assert.ok(start > -1, "找不到 orderedLanguages");
  const end = source.indexOf("\n}\n", start) + 3;
  const orderedLanguages = new Function(`${source.slice(start, end)}; return orderedLanguages;`)();

  const languages = [
    { code: "zh-CN", label: "中文（简体）" },
    { code: "en", label: "英语" },
    { code: "ja", label: "日语" },
    { code: "es", label: "西班牙语" },
    { code: "ro", label: "罗马尼亚语" }
  ];
  assert.deepEqual(
    orderedLanguages(languages, ["ro", "es", "not-exist"]).map(item => item.code),
    ["ro", "es", "zh-CN", "en", "ja"],
    "用过的靠前、去重、不存在的忽略，其余顺序不变"
  );
  assert.deepEqual(
    orderedLanguages(languages, []).map(item => item.code),
    ["zh-CN", "en", "ja", "es", "ro"],
    "没有使用记录时保持原顺序"
  );
});

test("老数据把语言记在 translation_language 列里也算", () => {
  const ctx = service();
  const now = new Date().toISOString();
  const id = conversation(ctx.db, { chatId: "tg:recent-4" });
  ctx.db.prepare(
    `INSERT INTO messages (conversation_id, direction, sender_name, body, translation_language, created_at)
     VALUES (?, 'out', '客服', '你好', 'ms', ?)`
  ).run(id, now);
  assert.deepEqual(ctx.translate.status().recentLanguages, ["ms"]);
  ctx.close();
});
