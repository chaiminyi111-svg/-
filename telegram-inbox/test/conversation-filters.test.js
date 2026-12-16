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
