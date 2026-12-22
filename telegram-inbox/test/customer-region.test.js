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

test("客户地区：拉美西语国家靠号段分开，不被当成西班牙", () => {
  const helpers = loadRegionHelpers();
  const cases = [
    ["51987654321@s.whatsapp.net", "秘鲁", "America/Lima"],
    ["5491123456789@s.whatsapp.net", "阿根廷", "America/Argentina/Buenos_Aires"],
    ["56912345678@s.whatsapp.net", "智利", "America/Santiago"],
    ["573001234567@s.whatsapp.net", "哥伦比亚", "America/Bogota"],
    ["584121234567@s.whatsapp.net", "委内瑞拉", "America/Caracas"],
    ["59171234567@s.whatsapp.net", "玻利维亚", "America/La_Paz"],
    ["593987654321@s.whatsapp.net", "厄瓜多尔", "America/Guayaquil"],
    ["595981234567@s.whatsapp.net", "巴拉圭", "America/Asuncion"],
    ["59891234567@s.whatsapp.net", "乌拉圭", "America/Montevideo"],
    ["18091234567@s.whatsapp.net", "多米尼加", "America/Santo_Domingo"]
  ];
  for (const [chatId, country, tz] of cases) {
    const region = helpers.customerRegion({ channel: "whatsapp", chatId, detectedLanguage: "es" });
    assert.equal(region.country, country, `${chatId} 应该认成${country}`);
    assert.equal(region.tz, tz, `${chatId} 时区不对`);
    assert.equal(region.source, "phone", "有号段就不该退回按语言猜");
  }

  // 西班牙本地号码 +34 仍然是西班牙，没被拉美抢走
  const spain = helpers.customerRegion({ channel: "whatsapp", chatId: "34612345678@s.whatsapp.net", detectedLanguage: "es" });
  assert.equal(spain.country, "西班牙");
  assert.equal(spain.tz, "Europe/Madrid");

  // WhatsApp 的 @lid 隐私 ID 里没有手机号，不能当成号段来认
  const lid = helpers.customerRegion({ channel: "whatsapp_web", chatId: "waweb:24:35742784995411@lid", detectedLanguage: "es" });
  assert.equal(lid.country, "西班牙语区", "@lid 只能按语言兜底");
  assert.equal(lid.source, "language");

  // 带账号前缀的真手机号仍然认得出
  const prefixed = helpers.customerRegion({ channel: "whatsapp_web", chatId: "waweb:24:51987654321@s.whatsapp.net" });
  assert.equal(prefixed.country, "秘鲁");

  // 北美 +1 没被多米尼加的 1809 抢走
  const usa = helpers.customerRegion({ channel: "whatsapp", chatId: "12125550123@s.whatsapp.net", detectedLanguage: "en" });
  assert.equal(usa.country, "美国 / 加拿大");
});

test("客户地区：一种语言跨多国时，列出可能的国家和当地时间", () => {
  const helpers = loadRegionHelpers();

  // 西语：inline 显示前三个国家 + 总数
  const es = helpers.customerClockText({ channel: "telegram", detectedLanguage: "es" });
  assert.match(es, /^客户语言：lang:es · 可能是 墨西哥 \d{2}:\d{2} \/ 哥伦比亚 \d{2}:\d{2} \/ 西班牙 \d{2}:\d{2} 等 20 国$/);

  // 悬停能看到全部国家和它们的时间
  const title = helpers.customerClockTitle({ channel: "telegram", detectedLanguage: "es" });
  assert.match(title, /从文字判断不出客户在哪/);
  const lines = title.split("\n");
  assert.equal(lines.length, 21, "标题头 + 20 个国家");
  assert.match(title, /秘鲁 \d{2}:\d{2}（UTC-5）/);
  assert.match(title, /西班牙 \d{2}:\d{2}（UTC\+1）/);

  // 英语也跨多国
  assert.match(helpers.customerClockText({ channel: "telegram", detectedLanguage: "en" }), /等 9 国$/);

  // 带地区码的语言直接定国家，不再列候选
  assert.match(
    helpers.customerClockText({ channel: "telegram", detectedLanguage: "zh-CN" }),
    /^客户语言：lang:zh-CN · 中国 UTC\+8 · 当地 \d{2}:\d{2}$/
  );
  const peruCode = helpers.customerRegion({ channel: "telegram", detectedLanguage: "es-PE" });
  assert.equal(peruCode.country, "秘鲁");
  assert.equal(peruCode.source, "code");
  assert.equal(helpers.languageCandidates({ detectedLanguage: "es-PE" }).length, 0);

  // 账号设了「这条线接哪个国家」就按它算，不再按语言猜
  const peruLine = helpers.customerRegion({
    channel: "whatsapp_web",
    chatId: "waweb:24:35742784995411@lid",
    detectedLanguage: "es",
    accountRegion: { country: "秘鲁", tz: "America/Lima" }
  });
  assert.equal(peruLine.country, "秘鲁");
  assert.equal(peruLine.source, "account");
  assert.match(
    helpers.customerClockText({ channel: "telegram_user", detectedLanguage: "es", accountRegion: { country: "秘鲁", tz: "America/Lima" } }),
    /^客户语言：lang:es · 秘鲁 UTC-5 · 当地 \d{2}:\d{2}$/
  );
  assert.match(
    helpers.customerClockTitle({ channel: "telegram_user", detectedLanguage: "es", accountRegion: { country: "秘鲁", tz: "America/Lima" } }),
    /渠道账号的默认地区/
  );

  // 但有真手机号时还是手机号准：西班牙客户打秘鲁线，显示西班牙
  const spainOnPeruLine = helpers.customerRegion({
    channel: "whatsapp",
    chatId: "34612345678@s.whatsapp.net",
    detectedLanguage: "es",
    accountRegion: { country: "秘鲁", tz: "America/Lima" }
  });
  assert.equal(spainOnPeruLine.country, "西班牙");
  assert.equal(spainOnPeruLine.source, "phone");

  // 账号没设时按本组地区算；账号设了就以账号为准
  const byGroup = helpers.customerRegion({
    channel: "whatsapp_web",
    chatId: "waweb:24:35742784995411@lid",
    detectedLanguage: "es",
    groupRegion: { country: "秘鲁", tz: "America/Lima" }
  });
  assert.equal(byGroup.country, "秘鲁");
  assert.equal(byGroup.source, "group");
  assert.match(
    helpers.customerClockText({ channel: "telegram_user", detectedLanguage: "es", groupRegion: { country: "秘鲁", tz: "America/Lima" } }),
    /^客户语言：lang:es · 秘鲁 UTC-5 · 当地 \d{2}:\d{2}$/
  );
  assert.match(
    helpers.customerClockTitle({ channel: "telegram_user", detectedLanguage: "es", groupRegion: { country: "秘鲁", tz: "America/Lima" } }),
    /本组的默认地区/
  );
  const accountBeatsGroup = helpers.customerRegion({
    channel: "telegram_user",
    detectedLanguage: "es",
    accountRegion: { country: "墨西哥", tz: "America/Mexico_City" },
    groupRegion: { country: "秘鲁", tz: "America/Lima" }
  });
  assert.equal(accountBeatsGroup.country, "墨西哥");
  assert.equal(accountBeatsGroup.source, "account");

  // 单一国家的语言保持原来的写法，不列清单
  const th = helpers.customerClockText({ channel: "telegram", detectedLanguage: "th" });
  assert.match(th, /^客户语言：lang:th · 泰国 UTC\+7 · 当地 \d{2}:\d{2}$/);
  assert.equal(helpers.languageCandidates({ detectedLanguage: "th" }).length, 0, "泰国只有一种可能，不用列");
});

test("客户地区：角标文案带语言、地区、时区和当地时间", () => {
  const helpers = loadRegionHelpers();
  const text = helpers.customerClockText({
    channel: "whatsapp",
    chatId: "8562012345678@s.whatsapp.net",
    detectedLanguage: "lo"
  });
  assert.match(text, /^客户语言：lang:lo · 老挝 UTC\+7 · 当地 \d{2}:\d{2}$/);

  // 秘鲁客户显示秘鲁时间，不是马德里时间
  const peru = helpers.customerClockText({
    channel: "whatsapp",
    chatId: "51987654321@s.whatsapp.net",
    detectedLanguage: "es"
  });
  assert.match(peru, /^客户语言：lang:es · 秘鲁 UTC-5 · 当地 \d{2}:\d{2}$/);

  // 没有地区信息时只显示语言，不硬编地区
  assert.equal(helpers.customerClockText({ channel: "telegram", detectedLanguage: "xx" }), "客户语言：lang:xx");
  assert.equal(helpers.customerClockText({ channel: "telegram" }), "");
});
