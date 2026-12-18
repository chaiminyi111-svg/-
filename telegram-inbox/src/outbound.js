const { getConversationById } = require("./store");
const { nowIso, toConversationSummary, toPublicMessage } = require("./util");

// 同一个会话的发送串成一条链，保证客服连发时渠道收到的顺序和打字顺序一致
const chains = new Map();

function serializeSend(key, task) {
  const previous = chains.get(key) || Promise.resolve();
  const run = previous.then(task, task);
  chains.set(key, run.then(() => {}, () => {}));
  return run;
}

// 渠道回执慢（WhatsApp 会话建立、Facebook 页面确认、MTProto RPC）时，
// 先给前端一条"已发出"的行，别让客服盯着"发送中"干等
function createOutboundPlaceholder(db, conversation, text, user, options = {}) {
  const now = nowIso();
  const rowId = Number(db.prepare(
    `INSERT INTO messages
       (conversation_id, telegram_message_id, direction, sender_id, sender_name,
        body, message_type, meta_json, language, delivery_status, delivery_updated_at, created_at)
     VALUES (?, NULL, 'out', ?, ?, ?, 'text', ?, NULL, 'sent', ?, ?)`
  ).run(
    conversation.id,
    user?.id ?? null,
    user?.displayName || user?.display_name || user?.username || "客服",
    text,
    JSON.stringify({ pendingAck: true, targetLanguage: options.targetLanguage || "auto" }),
    now,
    now
  ).lastInsertRowid);

  const message = toPublicMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(rowId));
  const conversationRow = getConversationById(db, conversation.id);
  return {
    message,
    conversation: toConversationSummary(conversationRow || conversation),
    pendingMessageId: rowId
  };
}

function markOutboundFailed(db, messageId, reason) {
  const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
  if (!row) return null;
  let meta = {};
  try {
    meta = JSON.parse(row.meta_json || "{}");
  } catch {
    meta = {};
  }
  db.prepare(
    `UPDATE messages SET delivery_status = 'failed', delivery_updated_at = ?, meta_json = ? WHERE id = ?`
  ).run(nowIso(), JSON.stringify({ ...meta, pendingAck: false, error: reason || "发送失败" }), messageId);
  return toPublicMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId));
}

module.exports = { createOutboundPlaceholder, markOutboundFailed, serializeSend };
