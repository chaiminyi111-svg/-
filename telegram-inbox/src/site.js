// 平台联系方式：登录页（招租）和套餐到期提示（续费）读同一份配置，超管在「管理 → 平台信息」里改。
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

function createSiteService({ db }) {
  function contact() {
    const telegram = getSetting(db, KEYS.telegram, "") || "";
    const wechat = getSetting(db, KEYS.wechat, "") || "";
    const note = getSetting(db, KEYS.note, "") || "";
    const qr = getSetting(db, KEYS.qr, "") || "";
    const enabled = (getSetting(db, KEYS.enabled, "1") || "1") !== "0";
    return {
      enabled,
      telegram,
      wechat,
      note,
      qr,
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

  return { contact, saveContact };
}

module.exports = { createSiteService, KEYS };
