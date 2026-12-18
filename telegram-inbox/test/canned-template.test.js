const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { openDatabase } = require("../src/db");
const { hashPassword } = require("../src/auth");

const script = path.join(__dirname, "..", "scripts", "copy-canned-template.js");

function run(dbPath, args) {
  return execFileSync(process.execPath, [script, ...args], {
    env: { ...process.env, DATABASE_PATH: dbPath, DATA_DIR: path.dirname(dbPath) },
    encoding: "utf8"
  });
}

function seed(dbPath) {
  const db = openDatabase(dbPath);
  const now = new Date().toISOString();
  const addUser = (username, displayName, role, active) => Number(db.prepare(
    "INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(username, displayName, hashPassword("pass-123456"), role, active, now, now).lastInsertRowid);
  const source = addUser("huadong1", "华东", "admin", 1);
  const agent = addUser("agent01", "1号", "agent", 1);
  const sleeper = addUser("agent02", "2号", "agent", 0);
  const addReply = (userId, title, content, sortOrder) => db.prepare(
    "INSERT INTO canned_replies (title, content, created_by, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(title, content, userId, sortOrder, now, now);
  addReply(source, "打招呼", "华东版打招呼", 1);
  addReply(source, "需要", "华东版需要", 2);
  addReply(source, "新加的一条", "华东新增", 3);
  addReply(agent, "打招呼", "1号自己的旧版", 1);
  addReply(agent, "老条目", "1号独有", 2);
  db.close();
  return { source, agent, sleeper };
}

function repliesOf(dbPath, userId) {
  const db = openDatabase(dbPath);
  const rows = db.prepare(
    "SELECT title, content, sort_order FROM canned_replies WHERE created_by = ? ORDER BY sort_order ASC, id ASC"
  ).all(userId);
  db.close();
  return rows;
}

test("快捷回复同步：--overwrite 是完整镜像，能重复跑", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-canned-"));
  const dbPath = path.join(dir, "test.db");
  const ids = seed(dbPath);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const args = ["--from", "huadong1", "--all-roles", "--include-inactive", "--overwrite", "--prune"];
  run(dbPath, args);

  const source = repliesOf(dbPath, ids.source);
  assert.deepEqual(repliesOf(dbPath, ids.agent), source, "目标要拿到一模一样的标题/正文/顺序");
  assert.deepEqual(repliesOf(dbPath, ids.sleeper), source, "停用的账号也要同步");

  const before = repliesOf(dbPath, ids.agent);
  run(dbPath, args);
  assert.deepEqual(repliesOf(dbPath, ids.agent), before, "再跑一次不能有变化");
});

test("快捷回复同步：不加 --overwrite 只补缺，不动别人改过的正文", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-canned-"));
  const dbPath = path.join(dir, "test.db");
  const ids = seed(dbPath);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  run(dbPath, ["--from", "huadong1", "--all-roles", "--include-inactive"]);

  const rows = repliesOf(dbPath, ids.agent);
  assert.equal(rows.find(row => row.title === "打招呼").content, "1号自己的旧版", "不加 --overwrite 不许覆盖");
  assert.ok(rows.some(row => row.title === "新加的一条"), "缺的条目要补上");
  assert.ok(rows.some(row => row.title === "老条目"), "别人独有的条目要留着");
});

test("快捷回复同步：默认跳过停用账号，--dry-run 不写库", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-canned-"));
  const dbPath = path.join(dir, "test.db");
  const ids = seed(dbPath);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  run(dbPath, ["--from", "huadong1", "--dry-run"]);
  assert.equal(repliesOf(dbPath, ids.agent).length, 2, "演练不能写库");

  run(dbPath, ["--from", "huadong1"]);
  assert.equal(repliesOf(dbPath, ids.sleeper).length, 0, "默认不给停用账号发");
});
