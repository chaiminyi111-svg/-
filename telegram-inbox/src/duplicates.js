// 同一客户在同一个分组里通过多个号进来 = 重复客户
// 会话主键形如 tgbot:12:345、waweb:3:8613800000000@s.whatsapp.net、mtproto:5:123、snapchat:2:abc，
// 去掉「渠道:账号ID:」前缀后剩下的就是客户本身，跨号才能对上。
const ACCOUNT_PREFIX = /^[a-z_]+:\d+:/;

function remoteKeyOf(chatKey) {
  return String(chatKey || "").replace(ACCOUNT_PREFIX, "");
}

function contactIdentity(row) {
  const username = String(row.username || "").trim().toLowerCase();
  if (username) return "u:" + username;
  const remote = remoteKeyOf(row.telegram_chat_id);
  if (remote) return "r:" + remote;
  return "t:" + String(row.title || "").trim().toLowerCase();
}

function collectRows(db, groupId) {
  const where = groupId ? "WHERE c.group_id = ?" : "";
  const sql = `
    SELECT c.id, c.group_id, c.channel, c.account_id, c.telegram_chat_id,
           c.title, c.username, c.status, c.last_message_at, c.created_at,
           a.label AS account_label, a.display_name AS account_display_name
      FROM conversations c
      LEFT JOIN channel_accounts a ON a.id = c.account_id
      ${where}
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC`;
  return groupId ? db.prepare(sql).all(Number(groupId)) : db.prepare(sql).all();
}

function accountLabel(row) {
  return row.account_label || row.account_display_name || (row.account_id ? `账号 #${row.account_id}` : "未绑定账号");
}

function buildIndex(rows) {
  const buckets = new Map();
  for (const row of rows) {
    const key = `${row.group_id || 0}|${row.channel}|${contactIdentity(row)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { key, groupId: row.group_id || null, channel: row.channel, rows: [] };
      buckets.set(key, bucket);
    }
    bucket.rows.push(row);
  }

  const byConversationId = new Map();
  const duplicates = [];
  for (const bucket of buckets.values()) {
    if (bucket.rows.length < 2) continue;
    const accounts = new Map();
    for (const row of bucket.rows) {
      if (!row.account_id) continue;
      if (!accounts.has(row.account_id)) {
        accounts.set(row.account_id, {
          id: row.account_id,
          label: accountLabel(row),
          conversationId: row.id,
          status: row.status,
          lastMessageAt: row.last_message_at || row.created_at || null
        });
      }
    }
    const latest = bucket.rows[0];
    const entry = {
      key: bucket.key,
      groupId: bucket.groupId,
      channel: bucket.channel,
      remoteId: remoteKeyOf(latest.telegram_chat_id),
      name: latest.title || latest.username || remoteKeyOf(latest.telegram_chat_id),
      username: latest.username || "",
      conversationCount: bucket.rows.length,
      accountCount: accounts.size,
      lastMessageAt: latest.last_message_at || latest.created_at || null,
      accounts: [...accounts.values()],
      conversationIds: bucket.rows.map(row => row.id)
    };
    duplicates.push(entry);
    for (const id of entry.conversationIds) byConversationId.set(id, entry);
  }

  duplicates.sort((left, right) => {
    if (right.accountCount !== left.accountCount) return right.accountCount - left.accountCount;
    return String(right.lastMessageAt || "").localeCompare(String(left.lastMessageAt || ""));
  });

  return { duplicates, byConversationId };
}

function duplicateReport(db, groupId) {
  return buildIndex(collectRows(db, groupId));
}

function duplicateConversationIds(db, groupId) {
  const { byConversationId } = duplicateReport(db, groupId);
  return [...byConversationId.keys()];
}

module.exports = {
  remoteKeyOf,
  contactIdentity,
  buildIndex,
  duplicateReport,
  duplicateConversationIds
};
