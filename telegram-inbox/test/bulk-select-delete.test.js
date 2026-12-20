const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// 按 <div> / </div> 计数找出某个 div 的结束位置，用来验证元素有没有被塞进折叠面板里
function elementRange(html, id) {
  const marker = html.indexOf(`id="${id}"`);
  if (marker < 0) return null;
  const start = html.lastIndexOf("<", marker);
  let depth = 0;
  let i = start;
  for (;;) {
    const nextOpen = html.indexOf("<div", i + 1);
    const nextClose = html.indexOf("</div>", i + 1);
    if (nextClose < 0) return null;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      depth += 1;
      i = nextOpen;
    } else {
      if (depth === 0) return { start, end: nextClose + "</div>".length };
      depth -= 1;
      i = nextClose;
    }
  }
}

test("勾选删除按钮不在「筛选」折叠面板里，否则超管根本点不到", () => {
  const html = read("public/index.html");
  const panel = elementRange(html, "sidebarFilters");
  const bar = elementRange(html, "bulkBar");
  assert.ok(panel && bar, "sidebarFilters 和 bulkBar 都要在");
  assert.ok(bar.start > panel.end, "bulkBar 必须在 sidebarFilters 之外");
  assert.ok(elementRange(html, "bulkSelectFooter").start > bar.end, "勾选操作条在列表上方、按钮下方");
});

test("勾选删除只有超级管理员看得到，别人连按钮都不显示", () => {
  const html = read("public/index.html");
  assert.match(html, /<button id="toggleSelectBtn"[^>]*>勾选删除<\/button>/);
  assert.match(html, /<div id="bulkBar" class="bulk-bar" hidden>/);

  const app = read("public/app.js");
  assert.match(app, /const selectBtn = \$\("#toggleSelectBtn"\);\s*\n\s*if \(selectBtn\) selectBtn\.hidden = !superAdmin;/);
  assert.match(app, /if \(!superAdmin && state\.bulkSelect\) exitBulkSelect\(\)/, "角色不对时自动退出勾选态");
  assert.match(app, /\$\("#toggleSelectBtn"\)\.addEventListener\("click", toggleBulkSelect\)/);
  assert.match(app, /\$\("#bulkSelectDelete"\)\.addEventListener\("click", deleteBulkSelected\)/);
  assert.match(app, /function deleteBulkSelected\(\) \{\s*\n\s*if \(!isSuperAdminUser\(\)\)/, "前端也挡一道");
});

test("勾选模式可以全选 / 取消全选当前列表", () => {
  const app = read("public/app.js");
  const start = app.indexOf("function toggleSelectAll()");
  assert.ok(start > -1, "要有 toggleSelectAll");
  const body = app.slice(start, app.indexOf("function renderBulkSelectFooter()", start));
  assert.match(body, /visibleConversations\(\)/, "只全选当前筛选出来的会话");
  assert.match(body, /state\.bulkSelected\.add\(item\.id\)/);
  assert.match(body, /state\.bulkSelected\.delete\(item\.id\)/);
  assert.match(app, /\$\("#bulkSelectAll"\)\.addEventListener\("click", toggleSelectAll\)/);
  assert.match(app, /allBtn\.textContent = total > 0 && count >= total \? "取消全选" : "全选"/);
});

test("删除所选走 ids 批量接口，确认文案说明重连也不会回来", () => {
  const app = read("public/app.js");
  const start = app.indexOf("function deleteBulkSelected()");
  const body = app.slice(start, app.indexOf("async function bulkDelete(", start));
  assert.match(body, /const ids = \[\.\.\.state\.bulkSelected\];/);
  assert.match(body, /bulkDelete\(\{ ids \}\)/);
  assert.match(body, /重连同步也不会再把这些老会话导回来/);
  assert.ok(body.indexOf("window.confirm") < body.indexOf("bulkDelete("), "确认在前、删除在后");
});

test("服务端批量删除接口仍然只给超级管理员", () => {
  const app = read("src/app.js");
  assert.match(app, /app\.post\("\/api\/conversations\/bulk-delete", requireSuperAdmin/);
});
