const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { hashPassword } = require("../src/auth");
const { rangeStart } = require("../src/day");
const { getStats, getLeadStats } = require("../src/store");
const { currentReset, resetToday } = require("../src/stats-reset");

const DAY_START_HOUR = 12;

function createConfig(tempDir) {
  return {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "超管",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    dayStartHour: DAY_START_HOUR,
    slaFirstResponseMinutes: 15,
    logLevel: "error"
  };
}

function seed(db) {
  const now = new Date().toISOString();
  const insertGroup = db.prepare(
    "INSERT INTO groups (name, leader_id, active, created_at, updated_at) VALUES (?, NULL, 1, ?, ?)"
  );
  const groupA = Number(insertGroup.run("甲组", now, now).lastInsertRowid);
  const groupB = Number(insertGroup.run("乙组", now, now).lastInsertRowid);

  const insertUser = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`
  );
  const leader = Number(insertUser.run("leader-a", "甲组组长", hashPassword("lead-pass-123"), "admin", groupA, now, now).lastInsertRowid);
  const agent = Number(insertUser.run("agent-a", "甲组客服", hashPassword("agent-pass-123"), "agent", groupA, now, now).lastInsertRowid);
  const viewer = Number(insertUser.run("viewer-a", "甲组统计员", hashPassword("viewer-pass-123"), "viewer", groupA, now, now).lastInsertRowid);
  const otherLeader = Number(insertUser.run("leader-b", "乙组组长", hashPassword("lead-b-pass-123"), "admin", groupB, now, now).lastInsertRowid);
  db.prepare("UPDATE groups SET leader_id = ? WHERE id = ?").run(leader, groupA);
  db.prepare("UPDATE groups SET leader_id = ? WHERE id = ?").run(otherLeader, groupB);

  return { groupA, groupB, leader, agent, viewer, otherLeader };
}

test("组长可以重置当日统计：只影响今天，历史不动，权限按分组隔离", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-stats-reset-"));
  const config = createConfig(tempDir);
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const app = createApp({ db, config, logger: createLogger("error") });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ids = seed(db);

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const login = async (username, password) => {
    const response = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    assert.equal(response.status, 200, `${username} 应该能登录`);
    return response.headers.getSetCookie()[0]?.split(";")[0] || "";
  };
  const post = async (cookie, body) => {
    const response = await fetch(base + "/api/stats/reset", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body || {})
    });
    return { response, data: await response.json().catch(() => ({})) };
  };
  const getJson = async (url, cookie) => {
    const response = await fetch(base + url, { headers: { cookie } });
    assert.equal(response.status, 200, url);
    return response.json();
  };

  const insertConversation = db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, group_id, assignee_id, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?, ?, ?)`
  );
  const insertMessage = db.prepare(
    `INSERT INTO messages (conversation_id, direction, sender_name, body, created_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const addThread = (chatId, title, groupId, assigneeId, atIso) => {
    const id = Number(insertConversation.run(chatId, title, groupId, assigneeId, atIso, atIso).lastInsertRowid);
    insertMessage.run(id, "in", title, "你好", atIso);
    return id;
  };

  const todayStart = rangeStart(1, new Date(), DAY_START_HOUR);
  const yesterday = new Date(todayStart.getTime() - 60 * 60 * 1000).toISOString();
  const earlierToday = new Date(Math.max(todayStart.getTime() + 1000, Date.now() - 60 * 60 * 1000)).toISOString();

  // 昨天的 1 个会话 + 今天重置前的 1 个会话
  addThread("tg:yesterday", "昨天客户", ids.groupA, ids.agent, yesterday);
  addThread("tg:earlier", "今天早些时候", ids.groupA, ids.agent, earlierToday);

  const leaderCookie = await login("leader-a", "lead-pass-123");
  const agentCookie = await login("agent-a", "agent-pass-123");
  const viewerCookie = await login("viewer-a", "viewer-pass-123");

  const before = await getJson("/api/stats?days=1", leaderCookie);
  assert.equal(before.stats.totals.newConversations, 1, "重置前今日进人 = 今天那个会话");
  assert.equal(before.reset, null);

  await t.test("客服和统计员没有重置权限", async () => {
    for (const cookie of [agentCookie, viewerCookie]) {
      const { response } = await post(cookie);
      assert.equal(response.status, 403);
    }
  });

  await t.test("组长只能重置本组，指定别的组会被拒", async () => {
    const { response, data } = await post(leaderCookie, { groupId: ids.groupB });
    assert.equal(response.status, 403);
    assert.match(data.error, /只能重置本组/);
  });

  let resetAt = null;
  await t.test("组长重置本组当日统计", async () => {
    const { response, data } = await post(leaderCookie);
    assert.equal(response.status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.reset.scope, "group");
    assert.equal(data.reset.groupId, ids.groupA);
    assert.equal(data.reset.byName, "甲组组长");
    assert.ok(data.reset.resetAt);
    resetAt = data.reset.resetAt;
    const auditRow = db.prepare("SELECT * FROM audit_logs WHERE action = 'stats.reset'").get();
    assert.ok(auditRow, "重置要留审计记录");
  });

  await t.test("重置后今日数字清零，昨天的数据不受影响", async () => {
    const today = await getJson("/api/stats?days=1", leaderCookie);
    assert.equal(today.stats.totals.newConversations, 0);
    assert.equal(today.stats.totals.messagesIn, 0);
    assert.equal(today.reset?.resetAt, resetAt);

    const week = await getJson("/api/stats?days=7", leaderCookie);
    assert.equal(week.stats.totals.newConversations, 1, "最近 7 天里昨天那个会话还在");
    assert.equal(week.stats.totals.messagesIn, 1);
    const todayBucket = week.stats.daily.at(-1);
    assert.equal(todayBucket.newConversations, 0, "今日那一格也要从重置时刻算");
  });

  await t.test("重置之后新进的客户照常计数", async () => {
    addThread("tg:after", "重置后客户", ids.groupA, ids.agent, new Date().toISOString());
    const today = await getJson("/api/stats?days=1", leaderCookie);
    assert.equal(today.stats.totals.newConversations, 1);
    assert.equal(today.stats.totals.messagesIn, 1);
  });

  await t.test("同组客服看到的也是重置后的数字，别的组不受影响", async () => {
    const agentView = await getJson("/api/stats?days=1", agentCookie);
    assert.equal(agentView.stats.totals.newConversations, 1);

    addThread("tg:group-b", "乙组客户", ids.groupB, null, new Date().toISOString());
    const otherCookie = await login("leader-b", "lead-b-pass-123");
    const otherView = await getJson("/api/stats?days=1", otherCookie);
    assert.equal(otherView.reset, null, "乙组没重置过");
    assert.equal(otherView.stats.totals.newConversations, 1);
  });

  await t.test("超管可以重置指定分组，也可以重置全站", async () => {
    const adminCookie = await login("admin", "admin-pass-123");
    const groupReset = await post(adminCookie, { groupId: ids.groupB });
    assert.equal(groupReset.response.status, 200);
    assert.equal(groupReset.data.reset.scope, "group");
    assert.equal(groupReset.data.reset.groupId, ids.groupB);

    const allReset = await post(adminCookie);
    assert.equal(allReset.response.status, 200);
    assert.equal(allReset.data.reset.scope, "all");

    const global = await getJson("/api/stats?days=1", adminCookie);
    assert.equal(global.stats.totals.newConversations, 0, "全站重置后超管视角清零");
    assert.equal(global.reset.scope, "all");

    const leaderView = await getJson("/api/stats?days=1", leaderCookie);
    assert.equal(leaderView.stats.totals.newConversations, 0, "全站重置对分组视角同样生效");
    assert.equal(leaderView.reset.scope, "all");
  });

  await t.test("线索统计同样按重置时刻重新计数", async () => {
    const info = currentReset(db, { scope: "group", scopeId: ids.groupA, dayStartHour: DAY_START_HOUR });
    assert.ok(info?.resetAt);
    assert.ok(getLeadStats(db, 1, { groupId: ids.groupA }).total >= 1, "不传 resetAt 时按整天算");
    assert.equal(getLeadStats(db, 1, { groupId: ids.groupA, resetAt: info.resetAt }).total, 0);
    assert.equal(getStats(db, 1, { groupId: ids.groupA, resetAt: info.resetAt }).totals.newConversations, 0);
  });

  await t.test("同一天重复重置只保留最后一条，跨天自动失效", async () => {
    const later = resetToday(db, {
      scope: "group",
      scopeId: ids.groupA,
      userId: ids.leader,
      dayStartHour: DAY_START_HOUR
    });
    assert.ok(later.resetAt >= resetAt);
    const rows = db.prepare("SELECT * FROM stats_resets WHERE scope = 'group' AND scope_id = ?").all(ids.groupA);
    assert.equal(rows.length, 1, "同一天同一分组只留一行");

    const tomorrow = new Date(Date.now() + 36 * 60 * 60 * 1000);
    const expired = currentReset(db, {
      scope: "group",
      scopeId: ids.groupA,
      dayStartHour: DAY_START_HOUR,
      now: tomorrow
    });
    assert.equal(expired, null, "第二天不该还沿用昨天的重置");
  });
});
