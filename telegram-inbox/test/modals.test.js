const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const publicDir = path.join(__dirname, "..", "public");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");

test("每个弹层都有关闭按钮，点遮罩和 Esc 才能统一关掉", () => {
  const modals = [...html.matchAll(/<div id="([A-Za-z]+Modal)" class="modal[^"]*"/g)].map(match => match[1]);
  assert.ok(modals.length >= 10, "弹层数量不对，选择器可能过期了");
  for (const id of modals) {
    const start = html.indexOf(`<div id="${id}"`);
    const end = html.indexOf('class="modal-close"', start);
    const next = html.indexOf('<div id="', start + 10);
    assert.ok(end > -1 && (next === -1 || end < next), `${id} 缺少 .modal-close 按钮`);
  }
});

test("遮罩点击与 Esc 走通用关闭逻辑，不再逐个写死", () => {
  assert.match(app, /event\.target !== modal\) return;\s*\n\s*closeModalElement\(modal\);/);
  assert.match(app, /function topVisibleModal\(\)/);
  assert.match(app, /function closeModalElement\(modal\)/);
});

test("渠道设置按段落折叠，段落结构完整", () => {
  const sections = [...html.matchAll(/<details class="channel-section" data-section="([a-z-]+)"/g)].map(match => match[1]);
  assert.deepEqual(sections, [
    "appearance",
    "customer-page",
    "jump-image",
    "share-card",
    "telegram",
    "whatsapp",
    "translate",
    "ai",
  ]);
  for (const id of ["channelsModal", "channelsClose", "telegramForm", "whatsappForm", "translateForm", "aiForm"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} 被改丢了`);
  }
});
