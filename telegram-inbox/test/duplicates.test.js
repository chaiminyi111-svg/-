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
  assert.equal(remoteKeyOf("facebook:2:abc"), "abc");
  assert.equal(remoteKeyOf("legacy-plain-id"), "legacy-plain-id");
});

test("同一客户在同一组的多个号上才算重复，跨组不算", () => {
  const rows = [
    { id: 1, group_id: 1, channel: "telegram", account_id: 10, telegram_chat_id: "tgbot:10:777", username: "DupUser", title: "客户甲", status: "open" },
    { id: 2, group_id: 1, channel: "telegram", account_id: 11, telegram_chat_id: "tgbot:11:777", username: "dupuser", title: "客户甲", status: "closed" },
    { id: 3, group_id: 1, channel: "telegram", account_id: 10, telegram_chat_id: "tgbot:10:888", username: "other", title: "客户乙", status: "open" },
    { id: 4, group_id: 2, channel: "telegram", account_id: 12, telegram_chat_id: "tgbot:12:777", username: "dupuser", title: "客户甲", status: "open" }
  ];
  const { duplicates, byConversationId } = buildIndex(rows);
  assert.equal(duplicates.length, 1);
  const entry = duplicates[0];
  assert.equal(entry.accountCount, 2);
  assert.equal(entry.conversationCount, 2);
  assert.equal(entry.groupId, 1);
  assert.deepEqual(entry.groupIds, [1]);
  assert.equal(byConversationId.has(1), true);
  assert.equal(byConversationId.has(2), true);
  assert.equal(byConversationId.has(4), false, "同一个客户在另一个组里不算重复");
  assert.equal(byConversationId.has(3), false, "只有一条会话的客户不算重复");
});

test("机器人会话按账号分组归属，账号也没分组就不跨组算重复", () => {
  // 账号有分组、会话没分组时，按账号分组归属
  const fallback = buildIndex([
    { id: 20, group_id: null, channel: "telegram_user", account_id: 9, telegram_chat_id: "mtproto:9:555", username: "tom", title: "Tom", status: "open", account_group_id: 2 },
    { id: 21, group_id: null, channel: "telegram", account_id: 10, telegram_chat_id: "tgbot:10:555", username: "tom", title: "Tom", status: "open", account_group_id: 2 }
  ]);
  assert.equal(fallback.duplicates.length, 1);
  assert.deepEqual(fallback.duplicates[0].groupIds, [2]);

  // 机器人号没有分组：与有分组的会话属于不同个体，不算重复
  const cross = buildIndex([
    { id: 12, group_id: null, channel: "telegram", account_id: 3, telegram_chat_id: "tgbot:3:8840139140", username: "ricky36990", title: "八号", status: "open", account_group_id: null },
    { id: 13, group_id: 1, channel: "telegram_user", account_id: 8, telegram_chat_id: "mtproto:8:8840139140", username: "ricky36990", title: "八号", status: "open", account_group_id: 1 }
  ]);
  assert.equal(cross.duplicates.length, 0, "没有分组的号与分组内的号之间不算重复");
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

test("机器人会话没有分组时按账号归属分组，别的组看不到", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const groupId = seedGroup(ctx.db, "跨号测试组");
  const accountId = seedAccount(ctx.db, groupId, "飞机号 C");
  const botId = seedAccount(ctx.db, groupId, "客服机器人");

  // 机器人会话：group_id 为空，渠道 telegram
  seedConversation(ctx.db, { chatId: "tgbot:" + botId + ":8840139140", accountId: botId, groupId: null, username: "ricky36990", title: "八号" });
  // 飞机号会话：group_id 属于该组，渠道 telegram_user
  seedConversation(ctx.db, { chatId: "mtproto:" + accountId + ":8840139140", accountId, groupId, username: "ricky36990", title: "八号" });

  const report = await request(ctx.base, "/api/duplicates", { cookie: rootCookie });
  assert.equal(report.data.total, 1, JSON.stringify(report.data));
  assert.equal(report.data.duplicates[0].accountCount, 2);

  // 组管理员（本组）也应看到
  const now = nowIso();
  ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('leader3', '三组管理员', ?, 'admin', 1, ?, ?, ?)`
  ).run(hashPassword("leader-pass-1"), groupId, now, now);
  const leaderCookie = await login(ctx.base, "leader3", "leader-pass-1");
  const leaderReport = await request(ctx.base, "/api/duplicates", { cookie: leaderCookie });
  assert.equal(leaderReport.response.status, 200, JSON.stringify(leaderReport.data));
  assert.equal(leaderReport.data.total, 1);

  // 其他组的管理员看不到
  const otherGroupId = seedGroup(ctx.db, "无关分组");
  ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('leader4', '四组管理员', ?, 'admin', 1, ?, ?, ?)`
  ).run(hashPassword("leader-pass-1"), otherGroupId, now, now);
  const otherCookie = await login(ctx.base, "leader4", "leader-pass-1");
  const otherReport = await request(ctx.base, "/api/duplicates", { cookie: otherCookie });
  assert.equal(otherReport.data.total, 0);
});

test("同一个客户在两个组里各来一次，不算重复", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const rootCookie = await login(ctx.base, "root", "root-pass-123");
  const groupA = seedGroup(ctx.db, "一组");
  const groupB = seedGroup(ctx.db, "二组");
  const accountA = seedAccount(ctx.db, groupA, "一组飞机号");
  const accountB = seedAccount(ctx.db, groupB, "二组飞机号");

  seedConversation(ctx.db, { chatId: "mtproto:" + accountA + ":556677", accountId: accountA, groupId: groupA, username: "sameguy", title: "同一个人" });
  seedConversation(ctx.db, { chatId: "mtproto:" + accountB + ":556677", accountId: accountB, groupId: groupB, username: "sameguy", title: "同一个人" });

  const report = await request(ctx.base, "/api/duplicates", { cookie: rootCookie });
  assert.equal(report.response.status, 200, JSON.stringify(report.data));
  assert.equal(report.data.total, 0, "跨组不算重复");

  const all = await request(ctx.base, "/api/conversations?status=all", { cookie: rootCookie });
  assert.equal(all.data.counts.duplicateContacts, 0);
  assert.equal(all.data.items.filter(item => item.duplicate).length, 0);
});
