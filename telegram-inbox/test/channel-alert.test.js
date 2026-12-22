const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("渠道掉线时告警条能直接去扫码", () => {
  const html = read("public/index.html");
  assert.match(html, /id="alertBannerAction"[^>]*hidden[^>]*>去重新扫码</, "告警条要有「去重新扫码」按钮");
  assert.match(html, /id="alertBannerClose"/, "收起按钮还在");
});

test("告警条点一次就响，且不受新消息静音影响", () => {
  const app = read("public/app.js");
  assert.match(app, /function playAlertSound\(/, "要有独立的告警音");
  assert.match(app, /new Audio\("\/sounds\/bright\.wav"\)/, "告警音固定用清脆那个");
  const raised = app.slice(app.indexOf('if (event.type === "alert.raised")'));
  assert.match(raised.slice(0, 400), /playAlertSound\(\)/, "收到 alert.raised 就响");
  assert.match(app, /alertBannerAction[\s\S]{0,200}openAccountsModal\(\)/, "按钮点了去账号池");
});

test("WhatsApp 登录失效后自己排一次重试", () => {
  const source = read("src/whatsapp-web.js");
  assert.match(source, /const LOGGED_OUT_RETRY_MS = 10 \* 60 \* 1000/, "10 分钟一次");
  assert.match(source, /scheduleLoggedOutRetry\(\);/, "登录失效要排重试");
  assert.match(source, /loggedOut: Boolean\(loggedOut\)/, "status 要暴露 loggedOut 给运维巡检判断");
});

test("掉线号要告警，从没登录过的号不告警", () => {
  const source = read("src/ops.js");
  assert.match(source, /if \(!status\.configured && !loggedOut\) continue;/, "只跳过从没登录过的号");
  assert.match(source, /登录已失效，客户消息收不到，去「上号 · 账号池」重新扫码/);
});
