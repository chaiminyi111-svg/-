#!/usr/bin/env node
// 交互式登录 Snapchat 网页版，把登录状态写入账号的浏览器 profile 目录。
// 用法：
//   npm run snapchat:login -- --account <channel_accounts.id>
//   npm run snapchat:login -- --session <profile 目录>
// 需要图形界面；服务器上可用 xvfb-run 包裹。
const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");
const config = require("../src/config");
const { openDatabase } = require("../src/db");
const { createPlaywrightBrowser, writeSessionMarker } = require("../src/snapchat");

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : "";
}

function resolveSessionPath() {
  const explicit = argValue("--session");
  if (explicit) return explicit;

  const accountId = Number(argValue("--account"));
  if (!accountId) {
    throw new Error("请通过 --account <账号ID> 或 --session <目录> 指定登录目标");
  }
  const db = openDatabase(config.dbPath);
  try {
    const row = db.prepare(
      "SELECT * FROM channel_accounts WHERE id = ? AND channel = 'snapchat'"
    ).get(accountId);
    if (!row) throw new Error(`找不到 Snapchat 账号 #${accountId}`);
    return row.session_path;
  } finally {
    db.close();
  }
}

async function main() {
  const sessionPath = resolveSessionPath();
  const browser = createPlaywrightBrowser({
    sessionPath,
    config: { ...config, snapchatHeadless: false },
    logger: console
  });

  console.log(`正在打开浏览器，profile 目录：${sessionPath}`);
  await browser.open();

  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    console.log("请在弹出的浏览器里完成 Snapchat 登录（账号密码 + 两步验证）。");
    await rl.question("确认已进入聊天界面后，按回车保存登录状态…");

    if (!(await browser.isLoggedIn())) {
      console.error("未检测到登录状态，请确认已进入 Snapchat 聊天界面后重试。");
      process.exitCode = 1;
      return;
    }

    const me = await browser.loggedInAs();
    writeSessionMarker(sessionPath, {
      loggedInAt: new Date().toISOString(),
      name: me?.name || ""
    });
    console.log("登录状态已保存。回到收件箱点「重连」即可开始同步。");
  } finally {
    rl.close();
    await browser.close();
  }
}

main().catch(error => {
  console.error(error?.message || String(error));
  process.exit(1);
});
