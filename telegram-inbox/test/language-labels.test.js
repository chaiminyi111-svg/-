const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { LANGUAGES } = require("../src/translate");

const EXPECTED = {
  "zh-CN": "中文（简体）",
  "zh-TW": "中文（繁体）",
  en: "英语",
  ja: "日语",
  ko: "韩语",
  vi: "越南语",
  th: "泰语",
  id: "印尼语",
  ms: "马来语",
  tl: "菲律宾语",
  km: "高棉语",
  my: "缅甸语",
  lo: "老挝语",
  hi: "印地语",
  bn: "孟加拉语",
  ur: "乌尔都语",
  ta: "泰米尔语",
  te: "泰卢固语",
  ml: "马拉雅拉姆语",
  ne: "尼泊尔语",
  si: "僧伽罗语",
  ar: "阿拉伯语",
  fa: "波斯语",
  he: "希伯来语",
  tr: "土耳其语",
  ru: "俄语",
  uk: "乌克兰语",
  kk: "哈萨克语",
  uz: "乌兹别克语",
  az: "阿塞拜疆语",
  ka: "格鲁吉亚语",
  hy: "亚美尼亚语",
  mn: "蒙古语",
  de: "德语",
  fr: "法语",
  es: "西班牙语",
  pt: "葡萄牙语",
  it: "意大利语",
  nl: "荷兰语",
  pl: "波兰语",
  cs: "捷克语",
  sk: "斯洛伐克语",
  hu: "匈牙利语",
  ro: "罗马尼亚语",
  bg: "保加利亚语",
  sr: "塞尔维亚语",
  hr: "克罗地亚语",
  el: "希腊语",
  sv: "瑞典语",
  da: "丹麦语",
  no: "挪威语",
  fi: "芬兰语",
  lt: "立陶宛语",
  lv: "拉脱维亚语",
  et: "爱沙尼亚语",
  sw: "斯瓦希里语",
  af: "南非荷兰语"
};

test("回复语言下拉用中文名，不再显示 English / 日本語 这类外文", () => {
  assert.equal(LANGUAGES.length, Object.keys(EXPECTED).length);
  // 线上客户说过马来语、罗马尼亚语，下拉里必须有，否则客服选不了
  for (const code of ["ms", "ro", "id", "es"]) {
    assert.ok(LANGUAGES.some(item => item.code === code), `缺 ${code}`);
  }
  for (const item of LANGUAGES) {
    assert.equal(item.label, EXPECTED[item.code], `${item.code} 要显示中文名`);
    assert.doesNotMatch(item.label, /[A-Za-z]{3}/, `${item.code} 的「${item.label}」还是外文`);
  }
});

test("前端兜底语言列表和服务端一致（接口没回来时下拉不会闪回外文）", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = app.indexOf("const FALLBACK_LANGUAGES = [");
  assert.ok(start > -1, "前端要有兜底语言列表");
  const block = app.slice(start, app.indexOf("];", start));
  const pairs = [...block.matchAll(/\["([a-zA-Z-]+)", "([^"]+)"\]/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(pairs, LANGUAGES.map(item => [item.code, item.label]));
});
