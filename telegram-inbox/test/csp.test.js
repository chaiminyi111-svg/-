const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const publicDir = path.join(__dirname, "..", "public");

test("页面里不写内联脚本（CSP 只允许 script-src 'self'）", () => {
  const pages = fs.readdirSync(publicDir).filter(name => name.endsWith(".html"));
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const html = fs.readFileSync(path.join(publicDir, page), "utf8");
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
      .filter(match => match[1].trim());
    assert.equal(inline.length, 0, `${page} 里有内联脚本，会被 CSP 拦掉`);
  }
});

test("下载页读取安装包信息的脚本是外链且文件存在", () => {
  const html = fs.readFileSync(path.join(publicDir, "download.html"), "utf8");
  assert.match(html, /<script src="\/download\.js"><\/script>/);
  assert.ok(fs.existsSync(path.join(publicDir, "download.js")));
});
