const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { getSetting, setSetting } = require("./db");

const IMAGE_KEY = "support_image_file";
const MIME_KEY = "support_image_mime";
const HOTSPOTS_KEY = "support_image_hotspots";
const UPDATED_KEY = "support_image_updated_at";
const WHATSAPP_SNAPSHOT_KEY = "support_image_whatsapp_url";
const TELEGRAM_SNAPSHOT_KEY = "support_image_telegram_url";
const MAX_BYTES = 10 * 1024 * 1024;

function imageDirectory(config) {
  return path.join(config.dataDir, "support");
}

function imagePath(config, fileName) {
  return path.join(imageDirectory(config), path.basename(String(fileName || "")));
}

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: "image/jpeg", extension: ".jpg" };
  }
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mimeType: "image/webp", extension: ".webp" };
  }
  return null;
}

function normalizeChannel(value) {
  const channel = String(value || "").toLowerCase();
  if (channel === "whatsapp" || channel === "wa") return "whatsapp";
  if (channel === "telegram" || channel === "tg") return "telegram";
  return "";
}

function normalizeHotspots(input) {
  if (!Array.isArray(input) || !input.length) {
    const error = new Error("请至少设置一个可点击区域");
    error.code = "VALIDATION";
    throw error;
  }
  if (input.length > 8) {
    const error = new Error("可点击区域最多 8 个");
    error.code = "VALIDATION";
    throw error;
  }

  return input.map(item => {
    const channel = normalizeChannel(item?.channel);
    const x = Number(item?.x);
    const y = Number(item?.y);
    const width = Number(item?.width ?? item?.w);
    const height = Number(item?.height ?? item?.h);
    if (!channel) {
      const error = new Error("可点击区域渠道只能是 WhatsApp 或 Telegram");
      error.code = "VALIDATION";
      throw error;
    }
    if (![x, y, width, height].every(Number.isFinite)) {
      const error = new Error("可点击区域坐标无效");
      error.code = "VALIDATION";
      throw error;
    }
    if (width < 1 || height < 1 || x < 0 || y < 0 || x + width > 100.5 || y + height > 100.5) {
      const error = new Error("可点击区域必须位于图片范围内");
      error.code = "VALIDATION";
      throw error;
    }
    return {
      channel,
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000,
      width: Math.round(width * 1000) / 1000,
      height: Math.round(height * 1000) / 1000
    };
  });
}

function parseHotspots(value) {
  try {
    return normalizeHotspots(JSON.parse(value || "[]"));
  } catch {
    return [];
  }
}

function readSupportImage(db, config) {
  const fileName = path.basename(String(getSetting(db, IMAGE_KEY, "") || ""));
  const fullPath = fileName ? imagePath(config, fileName) : "";
  const exists = Boolean(fileName && fs.existsSync(fullPath));
  const updatedAt = getSetting(db, UPDATED_KEY, "");
  return {
    fileName: exists ? fileName : "",
    imageUrl: exists ? `/support-image?v=${encodeURIComponent(fileName)}` : "",
    mimeType: exists ? getSetting(db, MIME_KEY, "image/png") : "",
    updatedAt: exists ? updatedAt : "",
    hotspots: exists ? parseHotspots(getSetting(db, HOTSPOTS_KEY, "[]")) : [],
    links: {
      whatsappUrl: getSetting(db, WHATSAPP_SNAPSHOT_KEY, ""),
      telegramUrl: getSetting(db, TELEGRAM_SNAPSHOT_KEY, "")
    }
  };
}

function saveSupportImage(db, config, { buffer, hotspots, links = {} }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    const error = new Error("请选择要保存的图片");
    error.code = "VALIDATION";
    throw error;
  }
  if (buffer.length > MAX_BYTES) {
    const error = new Error("图片不能超过 10MB");
    error.code = "VALIDATION";
    throw error;
  }
  const detected = detectImageType(buffer);
  if (!detected) {
    const error = new Error("只支持 PNG、JPEG 或 WebP 图片");
    error.code = "VALIDATION";
    throw error;
  }
  const normalizedHotspots = normalizeHotspots(hotspots);
  const directory = imageDirectory(config);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch {}

  const fileName = `customer-jump-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${detected.extension}`;
  const target = imagePath(config, fileName);
  fs.writeFileSync(target, buffer, { mode: 0o600 });

  const previous = path.basename(String(getSetting(db, IMAGE_KEY, "") || ""));
  const updatedAt = new Date().toISOString();
  setSetting(db, IMAGE_KEY, fileName);
  setSetting(db, MIME_KEY, detected.mimeType);
  setSetting(db, HOTSPOTS_KEY, JSON.stringify(normalizedHotspots));
  setSetting(db, UPDATED_KEY, updatedAt);
  setSetting(db, WHATSAPP_SNAPSHOT_KEY, String(links.whatsappUrl || ""));
  setSetting(db, TELEGRAM_SNAPSHOT_KEY, String(links.telegramUrl || ""));

  if (previous && previous !== fileName) {
    try { fs.rmSync(imagePath(config, previous), { force: true }); } catch {}
  }
  return readSupportImage(db, config);
}

function clearSupportImage(db, config) {
  const fileName = path.basename(String(getSetting(db, IMAGE_KEY, "") || ""));
  if (fileName) {
    try { fs.rmSync(imagePath(config, fileName), { force: true }); } catch {}
  }
  setSetting(db, IMAGE_KEY, "");
  setSetting(db, MIME_KEY, "");
  setSetting(db, HOTSPOTS_KEY, "[]");
  setSetting(db, UPDATED_KEY, "");
  setSetting(db, WHATSAPP_SNAPSHOT_KEY, "");
  setSetting(db, TELEGRAM_SNAPSHOT_KEY, "");
  return readSupportImage(db, config);
}

module.exports = {
  MAX_BYTES,
  clearSupportImage,
  detectImageType,
  imagePath,
  normalizeHotspots,
  readSupportImage,
  saveSupportImage
};
