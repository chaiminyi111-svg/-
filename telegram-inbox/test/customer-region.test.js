const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// 地区/时区那段逻辑写在浏览器脚本里，这里把它抠出来在 vm 里跑
function loadRegionHelpers() {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = source.indexOf("/* ---------- 客户地区 / 当地时间 ---------- */");
  const end = source.indexOf("function languageName(code) {");
  assert.ok(start > 0 && end > start, "没找到地区相关代码");
  const code = source.slice(start, end);
  const context = vm.createContext({ languageName: value => `lang:${value}`, Date, Intl });
  vm.runInContext(code, context);
  return context;
}

test("客户地区：WhatsApp 按号段认，Telegram 按语言兜底", () => {
  const helpers = loadRegionHelpers();

  const lao = helpers.customerRegion({ channel: "whatsapp", chatId: "8562012345678@s.whatsapp.net" });
  assert.equal(lao.country, "老挝");
  assert.equal(lao.tz, "Asia/Vientiane");
  assert.equal(lao.source, "phone");

  const china = helpers.customerRegion({ channel: "whatsapp_web", chatId: "8613800138000@s.whatsapp.net" });
  assert.equal(china.country, "中国");
  assert.equal(china.tz, "Asia/Shanghai");

  // 3 位号段优先于 1 位号段：+1 是北美，+852 是香港
  const hk = helpers.customerRegion({ channel: "whatsapp", chatId: "85291234567@s.whatsapp.net" });
  assert.equal(hk.country, "中国香港");

  const byLanguage = helpers.customerRegion({ channel: "telegram", detectedLanguage: "th" });
  assert.equal(byLanguage.country, "泰国");
  assert.equal(byLanguage.source, "language");

  assert.equal(helpers.customerRegion({ channel: "telegram" }), null);
});

test("客户地区：角标文案带语言、地区、时区和当地时间", () => {
  const helpers = loadRegionHelpers();
  const text = helpers.customerClockText({
    channel: "whatsapp",
    chatId: "8562012345678@s.whatsapp.net",
    detectedLanguage: "lo"
  });
  assert.match(text, /^客户语言：lang:lo · 老挝 UTC\+7 · 当地 \d{2}:\d{2}$/);

  // 没有地区信息时只显示语言，不硬编地区
  assert.equal(helpers.customerClockText({ channel: "telegram", detectedLanguage: "xx" }), "客户语言：lang:xx");
  assert.equal(helpers.customerClockText({ channel: "telegram" }), "");
});
