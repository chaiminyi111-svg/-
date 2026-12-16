// 重复客户：同一个客户在同一个分组里通过多个号进来。
// 会话主键形如 tgbot:12:345、mtproto:5:123、waweb:3:8613@s.whatsapp.net、facebook:2:abc，
// 去掉「渠道:账号ID:」前缀后剩下的就是客户本身，跨号才能对上。
// 每个分组是一个独立个体：同一个客户出现在两个组里不算重复，只有同组内多号才算。
// 机器人会话通常没有 group_id，要回落到账号所属分组；两边都没有分组的会话单独成组。
const ACCOUNT_PREFIX = /^[a-z_]+:\d+:/;

const CHANNEL_FAMILIES = {
  telegram: "telegram",
  telegram_bot: "telegram",
  telegram_user: "telegram",
  mtproto: "telegram",
  whatsapp: "whatsapp",
  whatsapp_web: "whatsapp",
  facebook: "facebook"
};

function remoteKeyOf(chatKey) {
  return String(chatKey || "").replace(ACCOUNT_PREFIX, "");
}

function channelFamily(channel) {
  const key = String(channel || "").toLowerCase();
  return CHANNEL_FAMILIES[key] || key;
}

function contactIdentity(row) {
  const username = String(row.username || "").trim().toLowerCase();
  if (username) return "u:" + username;
  const remote = remoteKeyOf(row.telegram_chat_id);
  if (remote) return "r:" + remote;
  return "t:" + String(row.title || "").trim().toLowerCase();
}

function effectiveGroupId(row) {
  if (row.group_id) return Number(row.group_id);
  if (row.account_group_id) return Number(row.account_group_id);
  return null;
}

function collectRows(db) {
  return db.prepare(`
    SELECT c.id, c.group_id, c.channel, c.account_id, c.telegram_chat_id,
           c.title, c.username, c.status, c.last_message_at, c.created_at,
           a.label AS account_label, a.display_name AS account_display_name,
           a.group_id AS account_group_id
      FROM conversations c
      LEFT JOIN channel_accounts a ON a.id = c.account_id
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC`).all();
}

function accountLabel(row) {
  return row.account_label || row.account_display_name || (row.account_id ? `账号 #${row.account_id}` : "未绑定账号");
}

function buildIndex(rows) {
  const buckets = new Map();
  for (const row of rows) {
    const groupId = effectiveGroupId(row);
    const key = `${groupId || 0}|${channelFamily(row.channel)}|${contactIdentity(row)}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { key, channel: channelFamily(row.channel), groupId, rows: [] };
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
          groupId: bucket.groupId,
          conversationId: row.id,
          status: row.status,
          lastMessageAt: row.last_message_at || row.created_at || null
        });
      }
    }
    const latest = bucket.rows[0];
    const entry = {
      key: bucket.key,
      channel: bucket.channel,
      groupId: bucket.groupId,
      groupIds: bucket.groupId ? [bucket.groupId] : [],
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

// groupId 为空 = 超级管理员，看全部；否则只看本组的重复客户
function scopeDuplicates(duplicates, groupId) {
  if (!groupId) return duplicates;
  const scope = Number(groupId);
  return duplicates.filter(entry => entry.groupId === scope);
}

function duplicateReport(db, groupId) {
  const index = buildIndex(collectRows(db));
  const duplicates = scopeDuplicates(index.duplicates, groupId);
  const byConversationId = new Map();
  for (const entry of duplicates) {
    for (const id of entry.conversationIds) byConversationId.set(id, entry);
  }
  return { duplicates, byConversationId };
}

function duplicateConversationIds(db, groupId) {
  return [...duplicateReport(db, groupId).byConversationId.keys()];
}

// 同一个客户在同一分组里、同一个渠道下的其它会话（多号接待同一个人的情况）
function relatedConversations(db, conversationId) {
  const rows = collectRows(db);
  const target = rows.find(row => Number(row.id) === Number(conversationId));
  if (!target) return { identity: null, items: [] };
  const groupId = effectiveGroupId(target);
  const family = channelFamily(target.channel);
  const identity = contactIdentity(target);
  const items = rows
    .filter(row => Number(row.id) !== Number(target.id))
    .filter(row => effectiveGroupId(row) === groupId)
    .filter(row => channelFamily(row.channel) === family && contactIdentity(row) === identity)
    .map(row => ({
      id: row.id,
      channel: channelFamily(row.channel),
      title: row.title || "",
      username: row.username || "",
      status: row.status,
      accountLabel: accountLabel(row),
      lastMessageAt: row.last_message_at || row.created_at || null
    }));
  return {
    identity: { key: identity, family, name: target.title || target.username || remoteKeyOf(target.telegram_chat_id) },
    items
  };
}

module.exports = {
  relatedConversations,
  remoteKeyOf,
  channelFamily,
  contactIdentity,
  buildIndex,
  duplicateReport,
  duplicateConversationIds
};
