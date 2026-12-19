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

// 只在一个会话还没有语言时定调；定过之后不再自动改，只有客服手动改才变
function nextConversationLanguage(currentLanguage, incomingLanguage, text) {
  const incoming = normalizeCode(incomingLanguage);
  if (!incoming) return null;
  if (normalizeCode(currentLanguage)) return null;
  if (isWeakLanguageSignal(text)) return null;
  return incoming;
}

function recordConversationLanguage(db, conversationId, incomingLanguage, text) {
  if (!db || !conversationId) return null;
  const incoming = normalizeCode(incomingLanguage);
  if (!incoming) return null;
  const row = db.prepare("SELECT detected_language FROM conversations WHERE id = ?").get(conversationId);
  const next = nextConversationLanguage(row?.detected_language, incoming, text);
  if (!next) return null;
  db.prepare("UPDATE conversations SET detected_language = ? WHERE id = ?").run(next, conversationId);
  return next;
}

module.exports = {
  isWeakLanguageSignal,
  letterWords,
  nextConversationLanguage,
  normalizeCode,
  recordConversationLanguage
};
