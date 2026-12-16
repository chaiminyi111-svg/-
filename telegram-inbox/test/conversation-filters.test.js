const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { getConversationCounts } = require("../src/store");

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convcounts-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 60 * 60000).toISOString();
  const insert = (fields) => {
    const defaults = {
      telegram_chat_id: `chat-${Math.random().toString(36).slice(2)}`,
      title: "客户",
      status: "open",
      last_message_direction: "in",
      unread_count: 0,
      assignee_id: null,
      assigned_at: null,
      first_response_at: null,
      created_at: now,
      updated_at: now
    };
    const row = { ...defaults, ...fields };
    const keys = Object.keys(row);
    return Number(db.prepare(
      `INSERT INTO conversations (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`
    ).run(...keys.map(key => row[key])).lastInsertRowid);
  };

  const userId = Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES ('kf', '客服', 'x', 'agent', 1, ?, ?)`
  ).run(now, now).lastInsertRowid);

  // 未读 + 客户最后说话
  insert({ unread_count: 3 });
  // 已读但客户最后说话（待处理）
  insert({ unread_count: 0 });
  // 已回复过的老会话
  insert({ last_message_direction: "out" });
  // 派了 1 小时还没人回（超时，SLA 30 分钟）
  insert({ assignee_id: userId, assigned_at: old });
  // 派了但已经回过（不算超时）
  insert({ assignee_id: userId, assigned_at: old, first_response_at: now });
  return db;
}

test("会话计数分出未读 / 待处理 / 超时三档", () => {
  const db = seed();
  try {
    const counts = getConversationCounts(db, { slaMinutes: 30 });
    assert.equal(counts.all, 5);
    assert.equal(counts.unread, 1, "只有一条有未读");
    assert.equal(counts.unanswered, 4, "最后一条是客户说的都算待处理");
    assert.equal(counts.overdue, 1, "只有派了单又没回的那条超时");
  } finally {
    db.close();
  }
});

test("没配 SLA 时不算超时，不会误报", () => {
  const db = seed();
  try {
    assert.equal(getConversationCounts(db, { slaMinutes: 0 }).overdue, 0);
  } finally {
    db.close();
  }
});

test("侧栏筛选条和按日分组都在页面上", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  for (const key of ["unread", "pending", "timeout"]) {
    assert.ok(html.includes(`data-filter="${key}"`), `缺少 ${key} 筛选`);
  }
  assert.match(app, /function visibleConversations\(\)/);
  assert.match(app, /state\.slaMinutes = Number\(data\.slaMinutes/);
});

test("跟进提醒：列建好了，摘要能带出来，到点会计数", () => {
  const { toConversationSummary } = require("../src/util");
  const db = seed();
  try {
    const columns = db.prepare("PRAGMA table_info(conversations)").all().map(row => row.name);
    assert.ok(columns.includes("follow_up_at"), "缺 follow_up_at");
    assert.ok(columns.includes("follow_up_note"), "缺 follow_up_note");

    const past = new Date(Date.now() - 3600000).toISOString();
    const future = new Date(Date.now() + 3600000).toISOString();
    db.prepare("UPDATE conversations SET follow_up_at = ?, follow_up_note = ? WHERE id = 1").run(past, "问报价");
    db.prepare("UPDATE conversations SET follow_up_at = ? WHERE id = 2").run(future);

    const summary = toConversationSummary(db.prepare("SELECT * FROM conversations WHERE id = 1").get());
    assert.equal(summary.followUpAt, past);
    assert.equal(summary.followUpNote, "问报价");
    assert.equal(getConversationCounts(db, {}).followUpDue, 1, "只有过期的那条算待跟进");
  } finally {
    db.close();
  }
});

test("快捷回复：分类字段、变量替换、输入 / 调出", () => {
  const { toCannedReply } = require("../src/util");
  const db = seed();
  try {
    const columns = db.prepare("PRAGMA table_info(canned_replies)").all().map(row => row.name);
    assert.ok(columns.includes("category"), "canned_replies 缺 category 列");
    assert.equal(toCannedReply({ id: 1, title: "t", content: "c", category: "报价" }).category, "报价");
  } finally {
    db.close();
  }
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /function applyCannedVariables/, "缺少变量替换");
  for (const variable of ["客户名", "账号", "客服", "日期"]) {
    assert.ok(app.includes(`{${variable}}`), `缺少变量 ${variable}`);
  }
  assert.match(app, /function slashQuery/, "缺少输入 / 调出");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.ok(html.includes('id="slashPicker"'));
  assert.ok(html.includes('id="cannedCategory"'));
});

test("素材库：表和接口都在，前端入口也挂上了", () => {
  const db = seed();
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
    assert.ok(tables.includes("media_assets"), "缺 media_assets 表");
    const columns = db.prepare("PRAGMA table_info(media_assets)").all().map(row => row.name);
    for (const column of ["name", "mime", "size", "filename", "uploaded_by"]) {
      assert.ok(columns.includes(column), `media_assets 缺 ${column}`);
    }
  } finally {
    db.close();
  }
  const server = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  for (const route of ['"/api/assets"', '"/api/assets/:id/file"', '"/api/assets/:id"']) {
    assert.ok(server.includes(route), `缺路由 ${route}`);
  }
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.ok(html.includes('id="assetsBtn"'));
  assert.ok(html.includes('id="assetsModal"'));
});

test("内部备注：表、接口、@提醒都在", () => {
  const db = seed();
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
    assert.ok(tables.includes("conversation_comments"), "缺 conversation_comments 表");
    const columns = db.prepare("PRAGMA table_info(conversation_comments)").all().map(row => row.name);
    for (const column of ["conversation_id", "user_id", "body", "created_at"]) {
      assert.ok(columns.includes(column), `conversation_comments 缺 ${column}`);
    }
  } finally {
    db.close();
  }
  const server = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.ok(server.includes('"/api/conversations/:id/comments"'));
  assert.ok(server.includes("comment.created"), "缺少实时推送");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.ok(html.includes('id="commentsBtn"'));
  assert.ok(html.includes('id="commentsPanel"'));
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /function renderMentionPicker/);
});
