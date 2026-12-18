const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

test("超级管理员侧栏有一键删除全部会话的按钮，别人看不到", () => {
  const html = read("public/index.html");
  assert.match(html, /<button id="wipeAllBtn"[^>]*hidden>/, "按钮默认隐藏，登录后按角色显示");
  assert.match(html, /只有超级管理员能用/, "标题要写明权限");

  const app = read("public/app.js");
  assert.match(app, /const wipeAllBtn = \$\("#wipeAllBtn"\);\s*\n\s*if \(wipeAllBtn\) wipeAllBtn\.hidden = !superAdmin;/);
  assert.match(app, /\$\("#wipeAllBtn"\)\.addEventListener\("click", wipeAllConversations\)/);
});

test("一键删除全部会话要连点两次确认，最后才发 all:true", () => {
  const app = read("public/app.js");
  const start = app.indexOf("function wipeAllConversations()");
  assert.ok(start > -1, "要有 wipeAllConversations");
  const body = app.slice(start, app.indexOf("function deleteBulkSelected()", start));

  assert.match(body, /if \(!isSuperAdminUser\(\)\)/, "前端也挡一道");
  assert.equal((body.match(/window\.confirm\(/g) || []).length, 2, "两次确认");
  assert.match(body, /bulkDelete\(\{ all: true \}\)/, "最后才发 all");
  assert.ok(body.indexOf("window.confirm") < body.indexOf("bulkDelete("), "确认在前、删除在后");
});

test("服务端 all 模式只对超级管理员开放，且不带条件时不会误删", () => {
  const app = read("src/app.js");
  assert.match(app, /app\.post\("\/api\/conversations\/bulk-delete", requireSuperAdmin/);
  assert.match(app, /const all = req\.body\?\.all === true;/);

  const store = read("src/store.js");
  const start = store.indexOf("function deleteConversationsBulk");
  const body = store.slice(start, store.indexOf("\nmodule.exports", start));
  assert.match(body, /else if \(!all\) \{/, "没有条件又没有 all 就什么都不删");
  assert.match(body, /return \{ deleted: \[\] \};/);
});
