const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createOpsService } = require("../src/ops");
const { createLogger } = require("../src/util");

const logger = createLogger("error");

function setup({ now, chatId = "" } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-ops-"));
  const config = {
    dbPath: path.join(tempDir, "test.db"),
    dataDir: tempDir,
    backupDir: path.join(tempDir, "backups"),
    adminUsername: "root",
    adminPassword: "root-pass-123",
    adminDisplayName: "超级管理员",
    dayStartHour: 12,
    slaFirstResponseMinutes: 15,
    opsChatId: chatId,
    alertGraceMinutes: 2,
    alertRenotifyMinutes: 30,
    opsIntervalMs: 60000,
    dailyReport: true,
    reportHour: 12,
    autoBackup: true,
    backupHour: 3,
    backupKeepDays: 14,
    autoCleanup: true,
    cleanupDay: 1,
    messageRetentionDays: 90
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  return { tempDir, config, db };
}

function fakeAccounts(statuses) {
  return {
    enabled: true,
    list: () => statuses
  };
}

test("account that stays offline past the grace window raises one alert", async () => {
  const ctx = setup();
  let clock = Date.parse("2026-12-02T02:00:00.000Z");
  const events = [];
  const sent = [];
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: { broadcast: event => events.push(event) },
    accounts: fakeAccounts([
      { id: 7, channel: "telegram_user", label: "飞机号A", available: true, status: { configured: true, running: false } }
    ]),
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store: {},
    now: () => new Date(clock),
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, text: async () => "" };
    }
  });

  await ops.checkHealth();
  assert.equal(events.length, 0, "首次发现不立即告警");

  clock += 60_000;
  await ops.checkHealth();
  assert.equal(events.length, 0, "1 分钟仍在宽限期内");

  clock += 90_000;
  await ops.checkHealth();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "alert.raised");
  assert.match(events[0].alert.message, /飞机号A 掉线/);
  assert.equal(ops.currentAlerts().length, 1);

  await ops.checkHealth();
  assert.equal(events.length, 1, "同一次故障只告警一次");

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("alert clears when the account comes back online", async () => {
  const ctx = setup();
  let clock = Date.parse("2026-12-02T02:00:00.000Z");
  const status = { configured: true, running: false };
  const events = [];
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: { broadcast: event => events.push(event) },
    accounts: { enabled: true, list: () => [
      { id: 8, channel: "telegram_bot", label: "@bot", available: true, status }
    ] },
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store: {},
    now: () => new Date(clock),
    fetchImpl: async () => ({ ok: true, text: async () => "" })
  });

  await ops.checkHealth();
  clock += 3 * 60_000;
  await ops.checkHealth();
  assert.equal(ops.currentAlerts().length, 1);

  status.running = true;
  await ops.checkHealth();
  assert.equal(ops.currentAlerts().length, 0);
  assert.equal(events.at(-1).type, "alert.cleared");

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("alerts go out to Telegram when a bot token and chat id are configured", async () => {
  const ctx = setup({ chatId: "-100123456" });
  const now = new Date("2026-12-02T02:00:00.000Z");
  ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, credentials_json, created_at, updated_at)
     VALUES ('telegram_bot', 1, '@opsbot', '/tmp/x', ?, ?, ?)`
  ).run(JSON.stringify({ token: "123:abc" }), now.toISOString(), now.toISOString());

  const calls = [];
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: null,
    accounts: fakeAccounts([]),
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store: {},
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, text: async () => "" };
    }
  });

  const result = await ops.sendTest();
  assert.equal(result.sent, true);
  assert.match(calls[0].url, /bot123:abc\/sendMessage$/);
  assert.equal(calls[0].body.chat_id, "-100123456");

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("daily report renders the previous stats day and only sends once", async () => {
  const ctx = setup({ chatId: "-100999" });
  ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, credentials_json, created_at, updated_at)
     VALUES ('telegram_bot', 1, '@opsbot', '/tmp/x', ?, ?, ?)`
  ).run(JSON.stringify({ token: "9:z" }), "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");

  const clock = new Date("2026-12-02T04:05:00.000Z");
  const messages = [];
  const store = {
    getStats: () => ({
      totals: { open: 2, pending: 1, unassigned: 1, avgFirstResponseMinutes: 6, slaBreaches: 1 },
      daily: [{ date: "2026-12-01", inbound: 3, outbound: 5, newConversations: 3 }]
    }),
    getTeamDailyStats: () => ({
      daily: [{
        date: "2026-12-01",
        team: { newContacts: 3, effectiveContacts: 2, duplicateContacts: 0 },
        employees: [
          { displayName: "一号客服", username: "a1", newContacts: 3, effectiveContacts: 2 },
          { displayName: "二号客服", username: "a2", newContacts: 0, effectiveContacts: 0 }
        ]
      }]
    }),
    getLeadStats: () => ({ total: 4, duplicate: 1, valid: 3 })
  };
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: null,
    accounts: fakeAccounts([]),
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store,
    now: () => clock,
    fetchImpl: async (url, init) => {
      messages.push(JSON.parse(init.body).text);
      return { ok: true, text: async () => "" };
    }
  });

  const first = await ops.runDailyReport();
  assert.equal(first.sent, true);
  assert.match(messages[0], /ailis 日报（统计日 2026-12-01/);
  assert.match(messages[0], /进人：3/);
  assert.match(messages[0], /新线索：4 条（重复 1 条）/);
  assert.match(messages[0], /1\. 一号客服  3 \/ 2/);
  assert.match(messages[0], /零进人客服：二号客服/);

  const second = await ops.runDailyReport();
  assert.equal(second, null, "同一天不重复推送");
  assert.equal(messages.length, 1);

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("backup runs once per day and keeps recent files", async () => {
  const ctx = setup();
  const clock = new Date("2026-12-02T03:10:00.000Z");
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: null,
    accounts: fakeAccounts([]),
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store: {},
    now: () => clock,
    fetchImpl: async () => ({ ok: true, text: async () => "" })
  });

  const result = await ops.runBackup();
  assert.ok(fs.existsSync(result.target));
  assert.equal(await ops.runBackup(), null, "同一天只备份一次");

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("monthly cleanup deletes old messages once per month", async () => {
  const ctx = setup();
  const clock = new Date("2026-12-01T04:30:00.000Z");
  let calls = 0;
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: null,
    accounts: fakeAccounts([]),
    admin: { cleanupOldMessages: options => { calls += 1; assert.equal(options.dryRun, false); return { deleted: 5 }; } },
    store: {},
    now: () => clock,
    fetchImpl: async () => ({ ok: true, text: async () => "" })
  });

  await ops.runCleanup();
  assert.equal(calls, 1);
  await ops.runCleanup();
  assert.equal(calls, 1, "同一个月不重复清理");

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});

test("WhatsApp 掉线待扫码要告警，从没登录过的号不告警", async () => {
  const ctx = setup();
  let clock = Date.parse("2026-12-02T02:00:00.000Z");
  const events = [];
  const ops = createOpsService({
    db: ctx.db,
    config: ctx.config,
    logger,
    broadcaster: { broadcast: event => events.push(event) },
    accounts: fakeAccounts([
      {
        id: 24,
        channel: "whatsapp_web",
        label: "+852 4691 1728",
        available: true,
        status: { configured: false, running: false, loggedOut: true, error: "WhatsApp 登录已失效，请重新扫码" }
      },
      {
        id: 26,
        channel: "whatsapp_web",
        label: "KARMILA",
        available: true,
        status: { configured: false, running: false, loggedOut: false, error: null }
      }
    ]),
    admin: { cleanupOldMessages: () => ({ deleted: 0 }) },
    store: {},
    now: () => new Date(clock),
    fetchImpl: async () => ({ ok: true, text: async () => "" })
  });

  await ops.checkHealth();
  clock += 3 * 60_000;
  await ops.checkHealth();

  const raised = events.filter(event => event.type === "alert.raised");
  assert.equal(raised.length, 1, "只有掉线那个号告警，从没登录过的不告警");
  assert.equal(raised[0].alert.key, "account:24");
  assert.match(raised[0].alert.message, /\+852 4691 1728 登录已失效/);
  assert.match(raised[0].alert.message, /重新扫码/);

  ctx.db.close();
  fs.rmSync(ctx.tempDir, { recursive: true, force: true });
});
