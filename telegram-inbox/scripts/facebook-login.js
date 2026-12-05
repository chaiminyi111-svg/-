#!/usr/bin/env node
// 在你自己的电脑上跑（需要有图形界面），登录 Facebook 网页版并把登录状态存成文件，
// 然后在「管理 → 渠道账号」里上传这个文件给对应的 Facebook 账号。
//
//   npm i --no-save playwright && npx playwright install chromium
//   node scripts/facebook-login.js            # 生成 facebook-storage-state.json
//
// 说明：Facebook 网页版没有二维码登录，所以必须在一台能看见浏览器的机器上完成一次登录
// （包括可能出现的「保存设备」「安全检查」确认），服务器只负责用这份登录状态无头收发消息。
const fs = require("node:fs");
const path = require("node:path");

const OUTPUT = path.resolve(process.argv[2] || "facebook-storage-state.json");
const START_URL = "https://www.facebook.com/messages/t/";

async function main() {
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch {
    console.error("缺少 playwright：请先执行 npm i --no-save playwright && npx playwright install chromium");
    process.exit(1);
  }

  console.log("即将打开浏览器，请在页面里登录 Facebook 并进入 Messenger 聊天列表，然后回到这里按回车。");
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(START_URL, { waitUntil: "domcontentloaded" });

  await new Promise(resolve => {
    process.stdin.resume();
    process.stdin.once("data", resolve);
  });

  const state = await context.storageState();
  if (!state.cookies?.length) {
    console.error("没有拿到 cookies，说明还没登录成功；请重新运行并确认页面已进入 Messenger 聊天列表。");
    await browser.close();
    process.exit(1);
  }
  const loggedIn = state.cookies.some(cookie => /(^|\.)facebook\.com$/.test(cookie.domain) && /c_user/.test(cookie.name));
  if (!loggedIn) {
    console.error("cookies 里没有 c_user，说明还没有真正登录 Facebook；请确认页面顶部已经是你的账号。");
    await browser.close();
    process.exit(1);
  }
  fs.writeFileSync(OUTPUT, JSON.stringify(state, null, 2), { mode: 0o600 });
  console.log(`登录状态已保存：${OUTPUT}`);
  console.log("把这个文件上传到台子的「管理 → 渠道账号 → Facebook 账号 → 上传登录状态」即可。");
  await browser.close();
}

main().catch(error => {
  console.error("登录失败：", error?.message || error);
  process.exit(1);
});
