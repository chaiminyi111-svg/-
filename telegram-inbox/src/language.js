// 客户语言只认第一句：后面客户回「OK / YES / thanks」这种各国都在用的词，
// 检测器会判成英语，把整个会话的回复语言带偏。这里做两道闸。

const UNIVERSAL_WORDS = new Set([
  "ok", "okay", "okey", "oki", "okk", "okok", "k", "kk", "kkk",
  "yes", "yep", "yeah", "yup", "ya", "no", "nope", "nah", "not",
  "sure", "fine", "good", "great", "nice", "perfect", "cool", "super", "bravo", "wow",
  "thanks", "thank", "thx", "tks", "ty", "please", "pls", "sorry", "welcome", "cheers",
  "hi", "hello", "hey", "bye", "goodbye", "dear", "sir", "madam", "bro", "friend",
  "lol", "haha", "hehe", "hmm", "oh", "ah", "done", "cancel", "help",
  "you", "your", "much", "very", "so", "too", "my", "and"
]);

function normalizeCode(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/_/g, "-");
  if (!raw || raw === "auto" || raw === "und" || raw === "unknown") return "";
  return raw;
}

// 去掉链接、@提及、数字、表情和标点，只留字母词
function letterWords(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[\w.]+/g, " ")
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
}

function letterCount(words) {
  return words.reduce((sum, word) => sum + [...word].length, 0);
}

// 这条消息够不够格代表客户的母语
function isWeakLanguageSignal(text) {
  const words = letterWords(text);
  if (!words.length) return true; // 纯数字、纯表情、纯链接
  if (letterCount(words) < 3) return true; // ok / 是 / はい 这种太短
  if (words.every(word => UNIVERSAL_WORDS.has(word))) return true; // ok ok / yes thanks
  return false;
}

// 定调规则：
// - 有把握的消息（一句正常的话）定下来就锁住，之后客户回「OK / YES」不会被带偏
// - 只有「Hi / Si / 👍」这种没把握的，先临时填上，界面至少有东西显示；
//   等客户说出一句完整的话再换成锁定的语言
function decideConversationLanguage(currentLanguage, incomingLanguage, text, { locked = false } = {}) {
  const incoming = normalizeCode(incomingLanguage);
  if (!incoming || locked) return null;
  if (!isWeakLanguageSignal(text)) return { language: incoming, locked: true };
  if (normalizeCode(currentLanguage)) return null;
  return { language: incoming, locked: false };
}

function recordConversationLanguage(db, conversationId, incomingLanguage, text) {
  if (!db || !conversationId) return null;
  const row = db
    .prepare("SELECT detected_language, language_locked FROM conversations WHERE id = ?")
    .get(conversationId);
  const decision = decideConversationLanguage(row?.detected_language, incomingLanguage, text, {
    locked: Boolean(row?.language_locked)
  });
  if (!decision) return null;
  db.prepare("UPDATE conversations SET detected_language = ?, language_locked = ? WHERE id = ?")
    .run(decision.language, decision.locked ? 1 : 0, conversationId);
  return decision.language;
}

// 老库回填：已经识别过的直接锁住，没识别的从最早一条客户消息里找（优先整句）
function backfillConversationLanguage(db) {
  const update = db.prepare("UPDATE conversations SET detected_language = ?, language_locked = ? WHERE id = ?");
  const inbound = db.prepare(
    `SELECT body, language FROM messages
     WHERE conversation_id = ? AND direction = 'in' AND language IS NOT NULL AND language <> ''
     ORDER BY created_at LIMIT 50`
  );
  let filled = 0;
  for (const row of db.prepare("SELECT id, detected_language FROM conversations").all()) {
    const known = normalizeCode(row.detected_language);
    if (known) {
      update.run(known, 1, row.id);
      continue;
    }
    const messages = inbound.all(row.id);
    if (!messages.length) continue;
    const strong = messages.find(message => !isWeakLanguageSignal(message.body));
    const pick = strong || messages[0];
    const language = normalizeCode(pick.language);
    if (!language) continue;
    update.run(language, strong ? 1 : 0, row.id);
    filled += 1;
  }
  return filled;
}

module.exports = {
  backfillConversationLanguage,
  decideConversationLanguage,
  isWeakLanguageSignal,
  letterWords,
  normalizeCode,
  recordConversationLanguage
};
