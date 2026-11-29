const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createTicketsService } = require("../src/tickets");
const { createApp } = require("../src/app");
const { createBroadcaster } = require("../src/realtime");
const { createLogger } = require("../src/util");

function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ticket-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: dir,
    dbPath: path.join(dir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass",
    adminDisplayName: "管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    maxMessageLength: 4096,
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const now = new Date().toISOString();
  const insertUser = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  );
  const agentId = Number(insertUser.run("agent-a", "客服 A", hashPassword("agent-pass"), "agent", now, now).lastInsertRowid);
  const agentBId = Number(insertUser.run("agent-b", "客服 B", hashPassword("agent-pass"), "agent", now, now).lastInsertRowid);
  const viewerId = Number(insertUser.run("viewer", "统计员", hashPassword("viewer-pass"), "viewer", now, now).lastInsertRowid);
  const conversationId = Number(db.prepare(
    `INSERT INTO conversations
       (telegram_chat_id, channel, title, status, assignee_id, last_message_preview, last_message_direction, created_at, updated_at)
     VALUES ('tg:1001', 'telegram', '客户甲', 'open', ?, '付款后没有开通', 'in', ?, ?)`
  ).run(agentId, now, now).lastInsertRowid);
  const messageId = Number(db.prepare(
    `INSERT INTO messages
       (conversation_id, telegram_message_id, direction, sender_name, body, message_type, created_at)
     VALUES (?, 'in-1001', 'in', '客户甲', '付款后没有开通', 'text', ?)`
  ).run(conversationId, now).lastInsertRowid);

  return {
    dir,
    config,
    db,
    conversationId,
    messageId,
    admin: { id: 1, displayName: "管理员", role: "admin" },
    agent: { id: agentId, displayName: "客服 A", role: "agent" },
    agentB: { id: agentBId, displayName: "客服 B", role: "agent" },
    viewer: { id: viewerId, displayName: "统计员", role: "viewer" },
    cleanup() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("ticket service creates scoped tickets and enforces permissions", () => {
  const fixture = createFixture();
  const { db, conversationId, admin, agent, agentB, viewer } = fixture;
  try {
    const tickets = createTicketsService({
      db,
      config: {},
      logger: createLogger("error"),
      sendReply: async () => ({})
    });

    const created = tickets.create(agent, {
      conversationId,
      title: "付款后未开通会员",
      description: "客户付款成功，但会员没有生效。",
      priority: "p1"
    });
    assert.match(created.ticketNo, /^TK-\d{8}-0001$/);
    assert.equal(created.assigneeId, agent.id);
    assert.equal(created.status, "new");
    assert.equal(created.conversationId, conversationId);
    assert.equal(created.requesterName, "客户甲");
    assert.ok(created.firstResponseDueAt);
    assert.ok(created.resolutionDueAt);

    const mine = tickets.list(agent, { view: "mine" });
    assert.equal(mine.total, 1);
    assert.equal(mine.counts.mine, 1);
    assert.equal(mine.counts.open, 1);

    assert.deepEqual(tickets.get(agent, created.id).events.map(event => event.type), ["created"]);
    assert.throws(() => tickets.get(agentB, created.id), error => error.code === "FORBIDDEN");
    assert.throws(() => tickets.list(viewer, { view: "all" }), error => error.code === "FORBIDDEN");
    assert.throws(() => tickets.assignees(viewer), error => error.code === "FORBIDDEN");
    assert.ok(tickets.assignees(admin).some(user => user.id === agent.id));

    const reassigned = tickets.update(admin, created.id, { assigneeId: agentB.id, priority: "p0" });
    assert.equal(reassigned.assigneeId, agentB.id);
    assert.equal(reassigned.priority, "p0");
    assert.notEqual(reassigned.resolutionDueAt, created.resolutionDueAt);
    assert.throws(() => tickets.update(agent, created.id, { status: "resolved" }), error => error.code === "FORBIDDEN");

    const resolved = tickets.update(admin, created.id, { status: "resolved" });
    assert.equal(resolved.status, "resolved");
    assert.ok(resolved.resolvedAt);
    assert.equal(tickets.list(admin, { view: "resolved" }).total, 1);

    const openAgain = tickets.create(admin, { title: "仍待处理", priority: "p2" });
    const ordered = tickets.list(admin, { view: "all" });
    assert.equal(ordered.items[0].id, openAgain.id);
    assert.equal(ordered.items.at(-1).id, created.id);
  } finally {
    fixture.cleanup();
  }
});

test("ticket replies sync to the conversation while internal notes stay private", async () => {
  const fixture = createFixture();
  const { db, conversationId, messageId, admin } = fixture;
  const sent = [];
  try {
    const tickets = createTicketsService({
      db,
      config: {},
      logger: createLogger("error"),
      sendReply: async (conversation, text, user) => {
        sent.push({ conversationId: conversation.id, text, userId: user.id });
        return { message: { id: messageId }, conversation };
      }
    });

    const ticket = tickets.create(admin, {
      conversationId,
      title: "需要回复客户",
      description: "请回复客户。",
      priority: "p2"
    });

    const note = await tickets.addComment(admin, ticket.id, {
      body: "先查一下订单状态",
      visibility: "internal"
    });
    assert.equal(sent.length, 0);
    assert.equal(note.event.type, "note");
    assert.equal(note.event.visibility, "internal");

    const reply = await tickets.addComment(admin, ticket.id, {
      body: "已经为您开通，请刷新试试。",
      visibility: "customer"
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, "已经为您开通，请刷新试试。");
    assert.equal(reply.event.type, "reply");
    assert.equal(reply.event.visibility, "customer");
    assert.equal(reply.event.messageId, messageId);
    assert.ok(reply.ticket.firstRespondedAt);

    const detail = tickets.get(admin, ticket.id);
    assert.equal(detail.ticket.firstRespondedAt, reply.ticket.firstRespondedAt);
    assert.equal(detail.events.length, 3);
  } finally {
    fixture.cleanup();
  }
});

test("ticket API authenticates, creates and lists tickets", async t => {
  const fixture = createFixture();
  const { config, db, conversationId, admin, agent, agentB, viewer } = fixture;
  const logger = createLogger("error");
  let telegram;
  telegram = {
    configured: true,
    async sendReply(conversation, text, user) {
      const now = new Date().toISOString();
      const result = db.prepare(
        `INSERT INTO messages
           (conversation_id, direction, sender_id, sender_name, body, message_type, delivery_status, created_at)
         VALUES (?, 'out', ?, ?, ?, 'text', 'sent', ?)`
      ).run(conversationId, user.id, user.displayName, text, now);
      db.prepare(
        "UPDATE conversations SET last_message_at = ?, last_message_preview = ?, last_message_direction = 'out' WHERE id = ?"
      ).run(now, text, conversationId);
      return { message: { id: Number(result.lastInsertRowid) }, conversation: { ...conversation, id: conversationId } };
    }
  };
  const broadcaster = createBroadcaster(logger);
  const app = createApp({ db, config, telegram, broadcaster, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const request = async (pathname, options = {}) => {
    const response = await fetch(base + pathname, {
      method: options.method || "GET",
      headers: {
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...(options.cookie ? { cookie: options.cookie } : {})
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    const text = await response.text();
    return { response, data: text ? JSON.parse(text) : {} };
  };
  const login = async (username, password) => {
    const { response } = await request("/api/auth/login", { method: "POST", body: { username, password } });
    assert.equal(response.status, 200);
    return response.headers.getSetCookie()[0].split(";")[0];
  };

  t.after(async () => {
    broadcaster.close();
    await new Promise(resolve => server.close(resolve));
    fixture.cleanup();
  });

  const agentCookie = await login("agent-a", "agent-pass");
  let cookie = await login("admin", "admin-pass");

  const anonymous = await request("/api/tickets");
  assert.equal(anonymous.response.status, 401);

  const viewerCookie = await login("viewer", "viewer-pass");
  const viewerAssignees = await request("/api/tickets/assignees", { cookie: viewerCookie });
  assert.equal(viewerAssignees.response.status, 403);

  const created = await request("/api/conversations/" + conversationId + "/tickets", {
    method: "POST",
    cookie: agentCookie,
    body: { title: "会话建单", priority: "p1" }
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.ticket.assigneeId, agent.id);
  const ticketId = created.data.ticket.id;

  const agentList = await request("/api/tickets?view=mine", { cookie: agentCookie });
  assert.equal(agentList.response.status, 200);
  assert.equal(agentList.data.total, 1);
  assert.equal(agentList.data.items[0].ticketNo, created.data.ticket.ticketNo);

  const otherAgentCookie = await login("agent-b", "agent-pass");
  const hidden = await request(`/api/tickets/${ticketId}`, { cookie: otherAgentCookie });
  assert.equal(hidden.response.status, 403);

  const adminList = await request("/api/tickets?view=all", { cookie });
  assert.equal(adminList.data.total, 1);

  const patched = await request(`/api/tickets/${ticketId}`, {
    method: "PATCH",
    cookie,
    body: { status: "in_progress", assigneeId: agentB.id }
  });
  assert.equal(patched.response.status, 200);
  assert.equal(patched.data.ticket.status, "in_progress");
  assert.equal(patched.data.ticket.assigneeId, agentB.id);

  const comment = await request(`/api/tickets/${ticketId}/comments`, {
    method: "POST",
    cookie,
    body: { body: "客服回复", visibility: "customer" }
  });
  assert.equal(comment.response.status, 201, JSON.stringify(comment.data));
  assert.equal(comment.data.event.visibility, "customer");
  assert.ok(comment.data.event.messageId);

  const viewerList = await request("/api/tickets", { cookie: viewerCookie });
  assert.equal(viewerList.response.status, 403);
  assert.ok(viewerList.data.error);
});
