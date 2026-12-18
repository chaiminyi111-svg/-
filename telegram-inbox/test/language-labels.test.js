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
  es: "西班牙语",
  fr: "法语",
  de: "德语",
  ru: "俄语",
  pt: "葡萄牙语",
  ar: "阿拉伯语",
  th: "泰语",
  vi: "越南语",
  id: "印尼语",
  it: "意大利语",
  tr: "土耳其语",
  hi: "印地语"
};

test("回复语言下拉用中文名，不再显示 English / 日本語 这类外文", () => {
  assert.equal(LANGUAGES.length, Object.keys(EXPECTED).length);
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
