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

test("快捷回复的文字和配图能在一个输入框里一起发出去", () => {
  const publicDir = path.join(__dirname, "..", "public");
  const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
  const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

  assert.match(html, /id="composerPending"/, "输入框上方要有「待发送图片」条");
  assert.match(app, /pendingMedia: null/, "state 里要记住挂着的图片");
  assert.match(app, /function stageComposerMedia\(/, "要能把图片挂到输入框上");
  assert.match(app, /function clearComposerMedia\(/, "要能撤掉挂着的图片");

  const insertStart = app.indexOf("async function insertCannedReply");
  const insertBody = app.slice(insertStart, app.indexOf("async function sendCannedReply", insertStart));
  assert.match(insertBody, /stageComposerMedia\(/, "插入快捷回复时配图也要挂上去");

  const sendStart = app.indexOf("async function sendMessage(");
  const sendBody = app.slice(sendStart, app.indexOf("function attachmentMessageType", sendStart));
  const pendingAt = sendBody.indexOf("if (state.pendingMedia)");
  const textAt = sendBody.indexOf("if (!text) return;");
  assert.ok(pendingAt > -1, "发送时要先看有没有挂着的图片");
  assert.ok(pendingAt < textAt, "挂图时就算没打字也要能发出去");
  assert.match(sendBody, /await uploadAttachment\(media\.file, text\)/, "文字当说明和图片一起发");
  assert.match(sendBody, /stageComposerMedia\(media\.file\)/, "发失败要把图还回去");

  const uploadStart = app.indexOf("async function uploadAttachment");
  const uploadBody = app.slice(uploadStart, app.indexOf("function attachmentMessageType", uploadStart));
  assert.match(uploadBody, /return true;/, "上传成功要返回 true");
  assert.match(uploadBody, /return false;/, "上传失败要返回 false");

  const selectStart = app.indexOf("async function selectConversation");
  const selectBody = app.slice(selectStart, selectStart + 4000);
  assert.match(selectBody, /clearComposerMedia\(\)/, "切会话要清掉挂着的图，别发错客户");
  assert.match(css, /\.composer-pending\[hidden\] \{ display: none; \}/);
});

// 快捷回复是每人一份：超管能切到任意客服的列表，客服只能看自己的
async function createUser(base, cookie, body) {
  const response = await fetch(`${base}/api/users`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data.user;
}

async function createReply(base, cookie, body) {
  const response = await fetch(`${base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data.reply;
}

test("超管能在快捷回复顶部切换到任意客服的列表，客服只能看自己的", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const rootCookie = await apiLogin(ctx.base, "root", "root-pass-123");

  const alice = await createUser(ctx.base, rootCookie, {
    username: "canned_alice", displayName: "客服小爱", password: "alice-pass-123", role: "agent"
  });
  const bob = await createUser(ctx.base, rootCookie, {
    username: "canned_bob", displayName: "客服小博", password: "bob-pass-123", role: "agent"
  });
  const aliceCookie = await apiLogin(ctx.base, "canned_alice", "alice-pass-123");
  const bobCookie = await apiLogin(ctx.base, "canned_bob", "bob-pass-123");

  const aliceReply = await createReply(ctx.base, aliceCookie, { title: "小爱的开场白", content: "亲，在的～" });
  const bobReply = await createReply(ctx.base, bobCookie, { title: "小博的报价", content: "这款 39.9 哦" });

  // 自己看自己：带出 owners 方便切换，但只能看到自己那一条
  const mine = await (await fetch(`${ctx.base}/api/canned-replies`, { headers: { cookie: bobCookie } })).json();
  assert.equal(mine.items.length, 1);
  assert.equal(mine.items[0].id, bobReply.id);
  assert.equal(mine.owner.displayName, "客服小博");
  assert.equal(mine.editable, true);
  assert.equal(mine.owners.length, 0, "客服没有切换下拉");

  // 超管切到小爱：列表换成她的，下拉里两个客服都在
  const asAlice = await (await fetch(`${ctx.base}/api/canned-replies?owner=${alice.id}`, { headers: { cookie: rootCookie } })).json();
  assert.equal(asAlice.owner.displayName, "客服小爱");
  assert.deepEqual(asAlice.items.map(item => item.id), [aliceReply.id]);
  assert.equal(asAlice.editable, true, "超管能改别人的");
  assert.ok(asAlice.owners.length >= 3, "超管下拉里能看到所有客服");
  assert.ok(asAlice.owners.some(item => item.id === alice.id && item.total === 1));
  assert.ok(asAlice.owners.some(item => item.id === bob.id && item.total === 1));

  // 客服想切到别人：403
  const denied = await fetch(`${ctx.base}/api/canned-replies?owner=${alice.id}`, { headers: { cookie: bobCookie } });
  assert.equal(denied.status, 403);

  // 客服不能替别人建 / 改 / 删
  const deniedCreate = await fetch(`${ctx.base}/api/canned-replies`, {
    method: "POST",
    headers: { cookie: bobCookie, "content-type": "application/json" },
    body: JSON.stringify({ title: "塞给小爱", content: "偷偷加一条", ownerId: alice.id })
  });
  assert.equal(deniedCreate.status, 403);
  const deniedPatch = await fetch(`${ctx.base}/api/canned-replies/${aliceReply.id}`, {
    method: "PATCH",
    headers: { cookie: bobCookie, "content-type": "application/json" },
    body: JSON.stringify({ content: "改掉" })
  });
  assert.equal(deniedPatch.status, 403);
  const deniedDelete = await fetch(`${ctx.base}/api/canned-replies/${aliceReply.id}`, {
    method: "DELETE",
    headers: { cookie: bobCookie }
  });
  assert.equal(deniedDelete.status, 403);

  // 超管替小爱新增、改、删
  const forAlice = await createReply(ctx.base, rootCookie, { title: "超管补的话术", content: "有货哦", ownerId: alice.id });
  assert.equal(forAlice.createdBy, alice.id);
  const patched = await fetch(`${ctx.base}/api/canned-replies/${aliceReply.id}`, {
    method: "PATCH",
    headers: { cookie: rootCookie, "content-type": "application/json" },
    body: JSON.stringify({ content: "亲，在的，稍等哈～" })
  });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).reply.content, "亲，在的，稍等哈～");

  const aliceList = await (await fetch(`${ctx.base}/api/canned-replies?owner=${alice.id}`, { headers: { cookie: rootCookie } })).json();
  assert.equal(aliceList.items.length, 2, "两条都挂在小爱名下");
  const removed = await fetch(`${ctx.base}/api/canned-replies/${forAlice.id}`, { method: "DELETE", headers: { cookie: rootCookie } });
  assert.equal(removed.status, 200);
  const afterRemove = await (await fetch(`${ctx.base}/api/canned-replies?owner=${alice.id}`, { headers: { cookie: rootCookie } })).json();
  assert.equal(afterRemove.items.length, 1);
});

test("超管可以调整别人列表的顺序，客服动不了别人的", async t => {
  const ctx = await startApi();
  t.after(() => ctx.close());
  const rootCookie = await apiLogin(ctx.base, "root", "root-pass-123");
  const carol = await createUser(ctx.base, rootCookie, {
    username: "canned_carol", displayName: "客服小卡", password: "carol-pass-123", role: "agent"
  });
  const carolCookie = await apiLogin(ctx.base, "canned_carol", "carol-pass-123");
  const first = await createReply(ctx.base, carolCookie, { title: "第一条", content: "一" });
  const second = await createReply(ctx.base, carolCookie, { title: "第二条", content: "二" });

  const reordered = await fetch(`${ctx.base}/api/canned-replies/order`, {
    method: "PUT",
    headers: { cookie: rootCookie, "content-type": "application/json" },
    body: JSON.stringify({ ids: [second.id, first.id], ownerId: carol.id })
  });
  assert.equal(reordered.status, 200, JSON.stringify(await reordered.clone().json()));
  assert.deepEqual((await reordered.json()).items.map(item => item.id), [second.id, first.id]);

  await createUser(ctx.base, rootCookie, {
    username: "canned_dave", displayName: "客服小戴", password: "dave-pass-123", role: "agent"
  });
  const daveCookie = await apiLogin(ctx.base, "canned_dave", "dave-pass-123");
  const denied = await fetch(`${ctx.base}/api/canned-replies/order`, {
    method: "PUT",
    headers: { cookie: daveCookie, "content-type": "application/json" },
    body: JSON.stringify({ ids: [second.id, first.id], ownerId: carol.id })
  });
  assert.equal(denied.status, 403, JSON.stringify(await denied.clone().json()));
});

test("快捷回复面板顶部有切换客服的下拉，切过去会改标题和可编辑状态", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<select id="cannedOwner"[^>]*>/, "顶部要有一个下拉");
  assert.match(html, /id="cannedOwnerRow"[^>]*hidden/, "默认藏起来，客服看不到");
  assert.match(html, /id="cannedModalHint"/, "标题旁边的说明要能跟着变");

  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(app, /function renderCannedOwnerPicker\(\)/, "要有下拉渲染");
  assert.match(app, /\$\("#cannedOwner"\)\.addEventListener\("change"/, "切换要重新拉列表");
  assert.match(app, /function renderCannedScope\(\)/, "标题 / 表单状态跟着 owner 走");
  assert.match(app, /ownerId: state\.cannedOwnerId \|\| null/, "新增和排序要带上归属");
  assert.match(app, /slash-picker-scope/, "输入框 / 列表要标出正在看谁的");
});
