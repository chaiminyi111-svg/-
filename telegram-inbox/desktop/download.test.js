const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");

const { downloadToFile } = require("./download");

// 模拟国际线路：第一次只发一半就掐断，之后按 Range 续传
function startFlakyServer(payload, { dropFirst = true } = {}) {
  const requests = [];
  let dropped = !dropFirst;
  const server = http.createServer((req, res) => {
    const range = req.headers.range || "";
    const start = Number((range.match(/bytes=(\d+)-/) || [])[1] || 0);
    requests.push({ range, start });
    const body = payload.subarray(start);
    res.setHeader("content-length", String(body.length));
    res.setHeader("accept-ranges", "bytes");
    if (start > 0) res.statusCode = 206;
    if (!dropped) {
      dropped = true;
      // 先让这半截数据真正发出去，再掐断，模拟"下到一半掉线"
      res.write(body.subarray(0, Math.floor(body.length / 2)), () => res.destroy());
      return;
    }
    res.end(body);
  });
  return { server, requests };
}

test("下载中断后从断点续传，最终文件完整", async t => {
  const payload = crypto.randomBytes(512 * 1024);
  const { server, requests } = startFlakyServer(payload);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/installer.zip`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-test-"));
  const target = path.join(dir, "installer.zip");

  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await downloadToFile(url, target, { timeoutMs: 5000 });
  const written = fs.readFileSync(target);
  assert.equal(written.length, payload.length);
  assert.equal(
    crypto.createHash("sha256").update(written).digest("hex"),
    crypto.createHash("sha256").update(payload).digest("hex")
  );
  assert.equal(requests.length, 2, "第二次请求应该续传");
  assert.match(requests[1].range, /^bytes=\d+-$/);
  assert.ok(requests[1].start > 0);
});

test("服务端不支持 Range（回 200）时从头重下，不会拼出坏文件", async t => {
  const payload = crypto.randomBytes(128 * 1024);
  const requests = [];
  let first = true;
  const server = http.createServer((req, res) => {
    requests.push(req.headers.range || "");
    if (first) {
      first = false;
      res.setHeader("content-length", String(payload.length));
      res.write(payload.subarray(0, 1024), () => res.destroy());
      return;
    }
    res.setHeader("content-length", String(payload.length));
    res.end(payload);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-test-"));
  const target = path.join(dir, "installer.zip");

  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await downloadToFile(`http://127.0.0.1:${server.address().port}/x.zip`, target, { timeoutMs: 5000 });
  const written = fs.readFileSync(target);
  assert.equal(written.length, payload.length);
  assert.equal(crypto.createHash("sha256").update(written).digest("hex"),
    crypto.createHash("sha256").update(payload).digest("hex"));
});

test("一直失败会抛错，不会静默留下半截文件", async t => {
  const server = http.createServer((req, res) => {
    res.statusCode = 500;
    res.end("boom");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-test-"));
  const target = path.join(dir, "installer.zip");

  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await assert.rejects(
    () => downloadToFile(`http://127.0.0.1:${server.address().port}/x.zip`, target, { attempts: 2, timeoutMs: 2000 }),
    /HTTP 500/
  );
});
