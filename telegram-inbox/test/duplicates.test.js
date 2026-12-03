const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger, nowIso } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const { hashPassword } = require("../src/auth");
const { remoteKeyOf, buildIndex } = require("../src/duplicates");

function createConfig(tempDir) {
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
    personalAccountsEnabled: true,
    logLevel: "error"
  };
}

async function startApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-dups-"));
  const config = createConfig(tempDir);
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const logger = createLogger("error");
  const accounts = createAccountsService({ db, config, logger });
  const app = createApp({ db, config, logger, accounts });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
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

function seedGroup(db, name) {
  const now = nowIso();
  return Number(
    db.prepare("INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)")
      .run(name, now, now).lastInsertRowid
  );
}

function seedAccount(db, groupId, label) {
  const now = nowIso();
  return Number(
    db.prepare(
      `INSERT INTO channel_accounts (channel, owner_id, label, session_path, group_id, created_at, updated_at)
       VALUES ('telegram_user', 1, ?, ?, ?, ?, ?)`
    ).run(label, "/tmp/" + label, groupId, now, now).lastInsertRowid
  );
}

function seedConversation(db, { chatId, accountId, groupId, username, title }) {
  const now = nowIso();
  return Number(
    db.prepare(
      `INSERT INTO conversations
         (telegram_chat_id, channel, account_id, group_id, chat_type, title, username, status,
          last_message_at, last_message_preview, last_message_direction, unread_count, created_at, updated_at)
       VALUES (?, 'telegram', ?, ?, 'private', ?, ?, 'open', ?, '你好', 'in', 1, ?, ?)`
    ).run(chatId, accountId, groupId, title || username || chatId, username || null, now, now, now).lastInsertRowid
  );
}

test("客户身份取号前缀之后的部分", () => {
  assert.equal(remoteKeyOf("tgbot:12:345"), "345");
  assert.equal(remoteKeyOf("mtproto:5:123456789"), "123456789");
  assert.equal(remoteKeyOf("waweb:3:8613800000000@s.whatsapp.net"), "8613800000000@s.whatsapp.net");
  assert.equal(remoteKeyOf("snapchat:2:abc"), "abc");
  assert.equal(remoteKeyOf("legacy-plain-id"), "legacy-plain-id");
});

test("同一分组里同一客户在多个号上出现才算重复，跨组不算", () => {
  const rows = [
    { id: 1, group_id: 1, channel: "telegram", account_id: 10, telegram_chat_id: "tgbot:10:777", username: "DupUser", title: "客户甲", status: "open" },
    { id: 2, group_id: 1, channel: "telegram", account_id: 11, telegram_chat_id: "tgbot:11:777", username: "dupuser", title: "客户甲", status: "closed" },
    { id: 3, group_id: 1, channel: "telegram", account_id: 10, telegram_chat_id: "tgbot:10:888", username: "other", title: "客户乙", status: "open" },
    { id: 4, group_id: 2, channel: "telegram", account_id: 12, telegram_chat_id: "tgbot:12:777", username: "dupuser", title: "客户甲", status: "open" }
  ];
  const { duplicates, byConversationId } = buildIndex(rows);
  assert.equal(duplicates.length, 1, "只有分组 1 里的同一客户跨了两个号");
  const groupOne = duplicates[0];
  assert.equal(groupOne.groupId, 1);
  assert.equal(groupOne.accountCount, 2);
  assert.equal(groupOne.conversationCount, 2);
  assert.equal(byConversationId.has(1), true);
  assert.equal(byConversationId.has(2), true);
  assert.equal(byConversationId.has(3), false, "只有一条会话的客户不算重复");
  assert.equal(byConversationId.has(4), false, "另一个分组里的同名客户不算重复");
});

test("重复客户在会话列表里被标注，可用「重复」筛选，统计员也能看到", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const groupId = seedGroup(ctx.db, "重复测试组");
  const accountA = seedAccount(ctx.db, groupId, "飞机号 A");
  const accountB = seedAccount(ctx.db, groupId, "飞机号 B");

  seedConversation(ctx.db, { chatId: "tgbot:" + accountA + ":777", accountId: accountA, groupId, username: "dupuser", title: "重复客户" });
  seedConversation(ctx.db, { chatId: "tgbot:" + accountB + ":777", accountId: accountB, groupId, username: "dupuser", title: "重复客户" });
  seedConversation(ctx.db, { chatId: "tgbot:" + accountA + ":999", accountId: accountA, groupId, username: "solo", title: "普通客户" });

  const report = await request(ctx.base, "/api/duplicates", { cookie: rootCookie });
  assert.equal(report.response.status, 200, JSON.stringify(report.data));
  assert.equal(report.data.total, 1);
  assert.equal(report.data.conversationCount, 2);
  const entry = report.data.duplicates[0];
  assert.equal(entry.accountCount, 2);
  assert.equal(entry.accounts.length, 2);
  assert.deepEqual(entry.accounts.map(item => item.label).sort(), ["飞机号 A", "飞机号 B"]);

  const all = await request(ctx.base, "/api/conversations?status=all", { cookie: rootCookie });
  const flagged = all.data.items.filter(item => item.duplicate);
  assert.equal(flagged.length, 2);
  assert.equal(all.data.counts.duplicateContacts, 1);

  const filtered = await request(ctx.base, "/api/conversations?status=all&duplicates=1", { cookie: rootCookie });
  assert.equal(filtered.data.items.length, 2);
  assert.equal(filtered.data.total, 2);

  // 统计员账号：只能看本组统计，也必须能看到重复客户
  const now = nowIso();
  ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('viewer1', '统计员一号', ?, 'viewer', 1, ?, ?, ?)`
  ).run(hashPassword("viewer-pass-1"), groupId, now, now);

  const viewerCookie = await login(ctx.base, "viewer1", "viewer-pass-1");
  const viewerReport = await request(ctx.base, "/api/duplicates", { cookie: viewerCookie });
  assert.equal(viewerReport.response.status, 200, JSON.stringify(viewerReport.data));
  assert.equal(viewerReport.data.total, 1);
  assert.equal(viewerReport.data.duplicates[0].accounts.length, 2);
});
