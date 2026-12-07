// 平台联系方式：登录页（招租）和套餐到期提示（续费）读同一份配置，超管在「管理 → 平台信息」里改。
const crypto = require("node:crypto");
const QRCode = require("qrcode");
const { getSetting, setSetting } = require("./db");

const KEYS = {
  enabled: "site.contact.enabled",
  telegram: "site.contact.telegram",
  wechat: "site.contact.wechat",
  note: "site.contact.note",
  qr: "site.contact.qr"
};

const LIMITS = { telegram: 64, wechat: 64, note: 200, qr: 500 };

function cleanText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

// 填图片地址就直出，填 t.me 这类链接就现生成二维码
const IMAGE_PATTERN = /^(?:data:image\/|\/|https?:\/\/[^?#]+\.(?:png|jpe?g|gif|webp|svg|bmp)(?:[?#]|$))/i;

function qrVersion(text) {
  return crypto.createHash("sha1").update(text).digest("hex").slice(0, 10);
}

function createSiteService({ db }) {
  const qrCache = new Map();

  function contact() {
    const telegram = getSetting(db, KEYS.telegram, "") || "";
    const wechat = getSetting(db, KEYS.wechat, "") || "";
    const note = getSetting(db, KEYS.note, "") || "";
    const qr = getSetting(db, KEYS.qr, "") || "";
    const enabled = (getSetting(db, KEYS.enabled, "1") || "1") !== "0";
    const qrIsImage = Boolean(qr) && IMAGE_PATTERN.test(qr);
    return {
      enabled,
      telegram,
      wechat,
      note,
      qr,
      // 前端只认 qrImage；qr 留原值给管理页回填
      qrImage: qr ? (qrIsImage ? qr : `/api/site/contact/qr.png?v=${qrVersion(qr)}`) : "",
      qrText: qr && !qrIsImage ? qr : "",
      // 没填任何联系方式时前端不显示入口
      visible: enabled && Boolean(telegram || wechat || note || qr)
    };
  }

  function saveContact(payload = {}) {
    const next = {
      enabled: payload.enabled === undefined ? contact().enabled : Boolean(payload.enabled),
      telegram: cleanText(payload.telegram, LIMITS.telegram),
      wechat: cleanText(payload.wechat, LIMITS.wechat),
      note: cleanText(payload.note, LIMITS.note),
      qr: cleanText(payload.qr, LIMITS.qr)
    };
    setSetting(db, KEYS.enabled, next.enabled ? "1" : "0");
    setSetting(db, KEYS.telegram, next.telegram);
    setSetting(db, KEYS.wechat, next.wechat);
    setSetting(db, KEYS.note, next.note);
    setSetting(db, KEYS.qr, next.qr);
    return contact();
  }

  async function qrPng() {
    const { qrText } = contact();
    if (!qrText) return null;
    const cached = qrCache.get(qrText);
    if (cached) return cached;
    const png = await QRCode.toBuffer(qrText, { type: "png", width: 512, margin: 1, errorCorrectionLevel: "M" });
    if (qrCache.size > 20) qrCache.clear();
    qrCache.set(qrText, png);
    return png;
  }

  return { contact, saveContact, qrPng };
}

module.exports = { createSiteService, KEYS };
