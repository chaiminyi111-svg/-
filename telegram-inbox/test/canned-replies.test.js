const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createAccountsService } = require("../src/accounts");
const { createLogger } = require("../src/util");

async function startApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cannedapi-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: dir,
    dbPath: path.join(dir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "root",
    adminPassword: "root-pass-123",
    adminDisplayName: "超级管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    personalAccountsEnabled: true,
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const logger = createLogger("error");
  const accounts = createAccountsService({ db, config, logger });
  const app = createApp({ db, config, logger, accounts });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  return {
    db,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise(resolve => server.close(resolve));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function apiLogin(base, username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password })
  });
  assert.equal(response.status, 200);
  return response.headers.getSetCookie()[0].split(";")[0];
}

// 1x1 PNG，够用来验证「图片素材能挂到快捷回复上」
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

async function uploadAsset(base, cookie, { name, mime, body }) {
  const response = await fetch(`${base}/api/assets?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie, "content-type": mime },
    body
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data.asset;
}

test("快捷回复能配图：图片挂上素材，接口带出预览地址", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const cookie = await apiLogin(ctx.base, "root", "root-pass-123");

  const asset = await uploadAsset(ctx.base, cookie, { name: "价目表.png", mime: "image/png", body: PNG });

  const created = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "价目表", content: "这是我们的价目表", category: "报价", assetId: asset.id })
  });
  assert.equal(created.status, 201);
  const { reply } = await created.json();
  assert.equal(reply.assetId, asset.id);
  assert.equal(reply.asset.id, asset.id);
  assert.equal(reply.asset.mime, "image/png");
  assert.equal(reply.asset.url, `/api/assets/${asset.id}/file`);
  assert.equal(reply.content, "这是我们的价目表");

  const list = await fetch(`${ctx.base}/api/canned-replies`, { headers: { cookie } });
  const items = (await list.json()).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].asset.url, `/api/assets/${asset.id}/file`);
});

test("快捷回复可以只发图片，也可以改图 / 去图", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const cookie = await apiLogin(ctx.base, "root", "root-pass-123");

  const first = await uploadAsset(ctx.base, cookie, { name: "a.png", mime: "image/png", body: PNG });
  const second = await uploadAsset(ctx.base, cookie, { name: "b.png", mime: "image/png", body: PNG });

  const created = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "只发图", content: "", assetId: first.id })
  });
  assert.equal(created.status, 201);
  const { reply } = await created.json();
  assert.equal(reply.content, "");
  assert.equal(reply.asset.id, first.id);

  const swapped = await fetch(`${ctx.base}/api/canned-replies/${reply.id}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ assetId: second.id })
  });
  assert.equal(swapped.status, 200);
  assert.equal((await swapped.json()).reply.asset.id, second.id);

  const cleared = await fetch(`${ctx.base}/api/canned-replies/${reply.id}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ assetId: null, content: "改成纯文字" })
  });
  assert.equal(cleared.status, 200);
  const clearedReply = (await cleared.json()).reply;
  assert.equal(clearedReply.asset, null);
  assert.equal(clearedReply.content, "改成纯文字");
});

test("快捷回复配图只收图片，文字和图片不能都空", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const cookie = await apiLogin(ctx.base, "root", "root-pass-123");

  const pdf = await uploadAsset(ctx.base, cookie, {
    name: "报价单.pdf",
    mime: "application/pdf",
    body: Buffer.from("%PDF-1.4 test")
  });

  const wrongType = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "PDF", content: "看附件", assetId: pdf.id })
  });
  assert.equal(wrongType.status, 400);
  assert.match((await wrongType.json()).error, /只能配图片/);

  const empty = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "空的", content: "" })
  });
  assert.equal(empty.status, 400);
  assert.match((await empty.json()).error, /至少要有一样/);
});

test("删掉素材时，引用它的快捷回复自动去掉配图", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const cookie = await apiLogin(ctx.base, "root", "root-pass-123");

  const asset = await uploadAsset(ctx.base, cookie, { name: "c.png", mime: "image/png", body: PNG });
  const created = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "带图", content: "看图", assetId: asset.id })
  });
  const { reply } = await created.json();

  const removed = await fetch(`${ctx.base}/api/assets/${asset.id}`, { method: "DELETE", headers: { cookie } });
  assert.equal(removed.status, 200);

  const list = await fetch(`${ctx.base}/api/canned-replies`, { headers: { cookie } });
  const items = (await list.json()).items;
  const row = items.find(item => item.id === reply.id);
  assert.equal(row.asset, null, "素材没了就不能再指向它");
  assert.equal(row.content, "看图");
});
