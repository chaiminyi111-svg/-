const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { saveSettings } = require("../src/assignment");
const { createDispatchService } = require("../src/dispatch");

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const now = new Date().toISOString();
  const groupId = Number(db.prepare(
    "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一组', 1, '', ?, ?)"
  ).run(now, now).lastInsertRowid);
  const mk = (username, role) => Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES (?, ?, 'x', ?, 1, ?, ?, ?)`
  ).run(username, username, role, groupId, now, now).lastInsertRowid);
  const leader = mk("组长", "admin");
  const agent = mk("客服甲", "agent");
  db.prepare("UPDATE groups SET leader_id = ? WHERE id = ?").run(leader, groupId);
  const conversation = (chatId, extra = {}) => Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, group_id, assignee_id, assigned_at, first_response_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    chatId,
    chatId,
    extra.status || "open",
    groupId,
    extra.assigneeId ?? null,
    extra.assignedAt ?? null,
    extra.firstResponseAt ?? null,
    now,
    now
  ).lastInsertRowid);
  return { db, groupId, leader, agent, conversation };
}

test("开关打开后巡检会把未派单会话派出去", async () => {
  const { db, leader, agent, conversation } = seed();
  try {
    saveSettings(db, { enabled: true, strategy: "least_active", maxActive: 0 });
    const id = conversation("c1");
    const sent = [];
    const dispatch = createDispatchService({
      db,
      config: {},
      logger: { info() {}, error() {} },
      broadcaster: null,
      sendAlert: async text => sent.push(text)
    });
    const result = await dispatch.sweep();
    assert.equal(result.assigned, 1);
    const assignee = db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id;
    assert.ok([leader, agent].includes(assignee), "派给本组接单的人：客服或组长");
    assert.equal(sent.length, 0);
  } finally {
    db.close();
  }
});

test("开关关闭时巡检不动未派单会话", async () => {
  const { db, conversation } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0 });
    const id = conversation("c1");
    const dispatch = createDispatchService({ db, config: {}, logger: { error() {} }, broadcaster: null });
    const result = await dispatch.sweep();
    assert.equal(result.assigned, 0);
    assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id, null);
  } finally {
    db.close();
  }
});

test("超时没人回复转给组长并提醒", async () => {
  const { db, groupId, leader, agent, conversation } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0, escalateMinutes: 30 });
    const old = new Date(Date.now() - 90 * 60_000).toISOString();
    const id = conversation("c1", { assigneeId: agent, assignedAt: old });
    const sent = [];
    const dispatch = createDispatchService({
      db,
      config: {},
      logger: { error() {} },
      broadcaster: null,
      sendAlert: async text => sent.push(text)
    });
    const result = await dispatch.sweep();
    assert.equal(result.escalated, 1);
    assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id, leader);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /没人回复/);
    const log = db.prepare(
      "SELECT detail FROM audit_logs WHERE action = 'conversation.escalated' AND target_id = ?"
    ).get(String(id));
    assert.ok(log, "升级要留审计");
    assert.equal(JSON.parse(log.detail).to, leader);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations WHERE group_id = ?").get(groupId).c, 1);
  } finally {
    db.close();
  }
});

test("已经回复过的会话不会因为超时被转走", async () => {
  const { db, leader, agent, conversation } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0, escalateMinutes: 30 });
    const old = new Date(Date.now() - 90 * 60_000).toISOString();
    const id = conversation("c1", { assigneeId: agent, assignedAt: old, firstResponseAt: old });
    const dispatch = createDispatchService({ db, config: {}, logger: { error() {} }, broadcaster: null });
    const result = await dispatch.sweep();
    assert.equal(result.escalated, 0);
    assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id, agent);
    assert.notEqual(agent, leader);
  } finally {
    db.close();
  }
});

test("超时升级关闭（0 分钟）时不做任何转派", async () => {
  const { db, agent, conversation } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0, escalateMinutes: 0 });
    const old = new Date(Date.now() - 90 * 60_000).toISOString();
    const id = conversation("c1", { assigneeId: agent, assignedAt: old });
    const dispatch = createDispatchService({ db, config: {}, logger: { error() {} }, broadcaster: null });
    const result = await dispatch.sweep();
    assert.equal(result.escalated, 0);
    assert.equal(db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(id).assignee_id, agent);
  } finally {
    db.close();
  }
});

test("超时升级会给新负责人和组长推站内提醒", async () => {
  const { db, leader, agent, conversation } = seed();
  try {
    saveSettings(db, { enabled: false, strategy: "least_active", maxActive: 0, escalateMinutes: 30 });
    const old = new Date(Date.now() - 90 * 60_000).toISOString();
    conversation("c1", { assigneeId: agent, assignedAt: old });
    const notices = [];
    const broadcaster = {
      broadcast(event, targetUserId = null) {
        if (event.type === "dispatch.escalated") notices.push(targetUserId);
      }
    };
    const dispatch = createDispatchService({ db, config: {}, logger: { error() {} }, broadcaster });
    await dispatch.sweep();
    assert.deepEqual(notices, [leader], "组长收到一次提醒（转给的也是组长，不重复推）");
  } finally {
    db.close();
  }
});
