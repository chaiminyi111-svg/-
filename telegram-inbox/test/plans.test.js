const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const { addMonths, describePlan, normalizeTier, PLAN_TIERS } = require("../src/plans");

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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-inbox-plans-"));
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
  return request(base, "/api/auth/login", { method: "POST", body: { username, password } });
}

async function setupGroupWithLeader(ctx) {
  const root = await login(ctx.base, "root", "root-pass-123");
  assert.equal(root.response.status, 200, JSON.stringify(root.data));
  const created = await request(ctx.base, "/api/groups", {
    method: "POST",
    cookie: root.cookie,
    body: { name: "套餐测试组" }
  });
  const groupId = created.data.group.id;
  const invite = await request(ctx.base, `/api/groups/${groupId}/invites`, {
    method: "POST",
    cookie: root.cookie
  });
  const register = await request(ctx.base, "/api/auth/register", {
    method: "POST",
    body: { code: invite.data.invite.code, username: "leader1", password: "leader-pass-1", displayName: "管理员一" }
  });
  assert.equal(register.response.status, 201, JSON.stringify(register.data));
  return { rootCookie: root.cookie, groupId, leaderCookie: register.cookie };
}

test("套餐档位换算：管理员占 1 席，每档 5 个统计员", () => {
  assert.deepEqual(PLAN_TIERS, [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(normalizeTier(7), null);
  assert.equal(normalizeTier("20"), 20);

  const plan = describePlan({ plan_tier: 10, plan_expires_at: "2099-01-01T00:00:00.000Z" });
  assert.equal(plan.seats, 10);
  assert.equal(plan.agentLimit, 9, "10 席里有 1 席是管理员");
  assert.equal(plan.viewerLimit, 5);
  assert.equal(plan.expired, false);

  assert.equal(describePlan({ plan_tier: null }).agentLimit, null);
  assert.equal(describePlan({ plan_tier: 5, plan_expires_at: "2000-01-01T00:00:00.000Z" }).expired, true);
});

test("自然月续期：月底不越界", () => {
  assert.equal(addMonths("2026-01-31T00:00:00.000Z", 1), "2026-02-28T00:00:00.000Z");
  assert.equal(addMonths("2026-03-15T08:00:00.000Z", 1), "2026-04-15T08:00:00.000Z");
  assert.equal(addMonths("2026-12-31T00:00:00.000Z", 1), "2027-01-31T00:00:00.000Z");
});

test("超级管理员开套餐后，客服与统计员数量按档位封顶", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const { rootCookie, groupId, leaderCookie } = await setupGroupWithLeader(ctx);

  const plan = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 5 }
  });
  assert.equal(plan.response.status, 200, JSON.stringify(plan.data));
  assert.equal(plan.data.group.plan.tier, 5);
  assert.equal(plan.data.group.plan.agentLimit, 4);
  assert.equal(plan.data.group.plan.viewerLimit, 5);
  assert.equal(plan.data.group.plan.expired, false);
  assert.ok(plan.data.group.plan.daysLeft >= 28, `默认续 1 个月，剩余 ${plan.data.group.plan.daysLeft} 天`);

  for (let i = 1; i <= 4; i += 1) {
    const created = await request(ctx.base, "/api/users", {
      method: "POST",
      cookie: leaderCookie,
      body: { username: `kefu${i}`, password: "kefu-pass-1", displayName: `客服${i}`, role: "agent" }
    });
    assert.equal(created.response.status, 201, `第 ${i} 个客服应创建成功：${JSON.stringify(created.data)}`);
  }

  const overflow = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "kefu5", password: "kefu-pass-1", displayName: "客服5", role: "agent" }
  });
  assert.equal(overflow.response.status, 409);
  assert.match(overflow.data.error, /套餐/);

  for (let i = 1; i <= 5; i += 1) {
    const viewer = await request(ctx.base, "/api/users", {
      method: "POST",
      cookie: leaderCookie,
      body: { username: `tongji${i}`, password: "kefu-pass-1", displayName: `统计${i}`, role: "viewer" }
    });
    assert.equal(viewer.response.status, 201, `第 ${i} 个统计员应创建成功：${JSON.stringify(viewer.data)}`);
  }

  const viewerOverflow = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "tongji6", password: "kefu-pass-1", displayName: "统计6", role: "viewer" }
  });
  assert.equal(viewerOverflow.response.status, 409);
  assert.match(viewerOverflow.data.error, /统计员/);

  const upgrade = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 10 }
  });
  assert.equal(upgrade.response.status, 200);
  assert.equal(upgrade.data.group.plan.agentLimit, 9);

  const afterUpgrade = await request(ctx.base, "/api/users", {
    method: "POST",
    cookie: leaderCookie,
    body: { username: "kefu5", password: "kefu-pass-1", displayName: "客服5", role: "agent" }
  });
  assert.equal(afterUpgrade.response.status, 201, "升级后可以继续加人");

  const me = await request(ctx.base, "/api/auth/me", { cookie: leaderCookie });
  assert.equal(me.data.plan.tier, 10);
  assert.equal(me.data.agentLimit, 9);
});

test("只有超级管理员能改套餐，档位不合法会被拒绝", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const { rootCookie, groupId, leaderCookie } = await setupGroupWithLeader(ctx);

  const byLeader = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: leaderCookie,
    body: { tier: 100 }
  });
  assert.equal(byLeader.response.status, 403);

  const badTier = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 7 }
  });
  assert.equal(badTier.response.status, 400);
  assert.match(badTier.data.error, /档位/);

  const cleared = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 20 }
  });
  assert.equal(cleared.data.group.plan.tier, 20);

  const off = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: null }
  });
  assert.equal(off.data.group.plan.tier, null);
  assert.equal(off.data.group.plan.expiresAt, null);
});

test("套餐到期后不能登录，已登录会话立即被拦，续期后恢复", async t => {
  const ctx = await startApp();
  t.after(() => ctx.close());
  const { rootCookie, groupId } = await setupGroupWithLeader(ctx);

  const active = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 5, months: 1 }
  });
  assert.equal(active.response.status, 200);

  const leader = await login(ctx.base, "leader1", "leader-pass-1");
  assert.equal(leader.response.status, 200);
  const okList = await request(ctx.base, "/api/users", { cookie: leader.cookie });
  assert.equal(okList.response.status, 200);

  const expired = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 5, expiresAt: "2020-01-01T00:00:00.000Z" }
  });
  assert.equal(expired.data.group.plan.expired, true);

  const blocked = await request(ctx.base, "/api/users", { cookie: leader.cookie });
  assert.equal(blocked.response.status, 403);
  assert.equal(blocked.data.planExpired, true);
  assert.match(blocked.data.error, /到期/);

  const relogin = await login(ctx.base, "leader1", "leader-pass-1");
  assert.equal(relogin.response.status, 403);
  assert.match(relogin.data.error, /到期/);

  const renewed = await request(ctx.base, `/api/groups/${groupId}/plan`, {
    method: "PUT",
    cookie: rootCookie,
    body: { tier: 5, months: 1 }
  });
  assert.equal(renewed.data.group.plan.expired, false);

  const afterRenew = await login(ctx.base, "leader1", "leader-pass-1");
  assert.equal(afterRenew.response.status, 200, JSON.stringify(afterRenew.data));
});
