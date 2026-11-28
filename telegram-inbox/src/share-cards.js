const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const QRCode = require("qrcode");
const { detectImageType } = require("./support-image");

const MAX_BYTES = 10 * 1024 * 1024;

function normalizeChannel(value) {
  const channel = String(value || "").toLowerCase();
  if (channel === "whatsapp" || channel === "wa") return "whatsapp";
  if (channel === "telegram" || channel === "tg") return "telegram";
  return "";
}

function defaultTitle(channel) {
  return channel === "whatsapp" ? "WhatsApp 加好友" : "Telegram 加好友";
}

function validateTarget(channel, targetUrl) {
  const target = String(targetUrl || "").trim();
  if (channel === "whatsapp" && !/^https:\/\/wa\.me\/\d{7,15}$/.test(target)) {
    const error = new Error("WhatsApp 跳转账号未设置或格式不正确");
    error.code = "VALIDATION";
    throw error;
  }
  if (channel === "telegram" && !/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}$/.test(target)) {
    const error = new Error("Telegram 跳转账号未设置或格式不正确");
    error.code = "VALIDATION";
    throw error;
  }
  return target;
}

function cardDirectory(config) {
  return path.join(config.dataDir, "share-cards");
}

function cardFilePath(config, code, extension = "") {
  return path.join(cardDirectory(config), `${path.basename(code)}${extension}`);
}

function publicCard(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    channel: row.channel,
    title: row.title,
    targetUrl: row.target_url,
    imageUrl: `/share-cards/${row.code}/image`,
    sharePath: `/s/${row.code}`,
    createdAt: row.created_at
  };
}

function listShareCards(db) {
  const rows = db.prepare(
    "SELECT * FROM share_cards WHERE active = 1 ORDER BY id DESC"
  ).all();
  return rows.map(publicCard);
}

function getShareCardByCode(db, code) {
  const value = String(code || "");
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(value)) return null;
  return db.prepare("SELECT * FROM share_cards WHERE code = ? AND active = 1").get(value) || null;
}

function getShareCardById(db, id) {
  return db.prepare("SELECT * FROM share_cards WHERE id = ? AND active = 1").get(id) || null;
}

function createShareCard(db, config, { buffer, channel, targetUrl, title, createdBy = null }) {
  const normalizedChannel = normalizeChannel(channel);
  if (!normalizedChannel) {
    const error = new Error("分享卡渠道只能是 WhatsApp 或 Telegram");
    error.code = "VALIDATION";
    throw error;
  }
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    const error = new Error("请先生成或上传分享卡图片");
    error.code = "VALIDATION";
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error("分享卡图片不能超过 10MB");
    error.code = "VALIDATION";
    throw error;
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    const error = new Error("只支持 PNG、JPEG 或 WebP 图片");
    error.code = "VALIDATION";
    throw error;
  }
  const target = validateTarget(normalizedChannel, targetUrl);
  const cardTitle = String(title || defaultTitle(normalizedChannel)).trim().slice(0, 120);
  const directory = cardDirectory(config);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}

  let code = "";
  let filePath = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    code = crypto.randomBytes(6).toString("base64url").slice(0, 9);
    if (getShareCardByCode(db, code)) continue;
    filePath = cardFilePath(config, code, detected.extension);
    if (fs.existsSync(filePath)) continue;
    fs.writeFileSync(filePath, buffer, { mode: 0o600 });
    try {
      db.prepare(
        `INSERT INTO share_cards
          (code, channel, target_url, image_file, image_mime, title, created_by, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(
        code,
        normalizedChannel,
        target,
        path.basename(filePath),
        detected.mimeType,
        cardTitle,
        createdBy,
        new Date().toISOString()
      );
      return publicCard(getShareCardByCode(db, code));
    } catch (error) {
      try { fs.rmSync(filePath, { force: true }); } catch {}
      if (!String(error.message || "").includes("UNIQUE")) throw error;
    }
  }
  const error = new Error("生成分享码失败，请重试");
  error.code = "SERVER";
  throw error;
}

function deleteShareCard(db, config, id) {
  const row = getShareCardById(db, id);
  if (!row) return false;
  try {
    fs.rmSync(cardFilePath(config, row.image_file), { force: true });
  } catch {}
  db.prepare("DELETE FROM share_cards WHERE id = ?").run(id);
  return true;
}

function shareCardImagePath(config, card) {
  if (!card?.image_file) return "";
  return path.join(cardDirectory(config), path.basename(card.image_file));
}

async function shareCardQrDataUrl(url) {
  return QRCode.toDataURL(url, {
    width: 512,
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#111827", light: "#ffffff" }
  });
}

module.exports = {
  MAX_BYTES,
  createShareCard,
  deleteShareCard,
  getShareCardByCode,
  getShareCardById,
  listShareCards,
  publicCard,
  shareCardImagePath,
  shareCardQrDataUrl
};
