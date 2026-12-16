"use strict";

const crypto = require("node:crypto");

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[ch]);
}

// 落地页地址不能被猜到，否则别人可以顺着编号把整个号池扒走
function ensureSlug(db, accountId) {
  const row = db.prepare("SELECT id, landing_slug FROM channel_accounts WHERE id = ?").get(accountId);
  if (!row) return null;
  if (row.landing_slug) return row.landing_slug;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = crypto.randomBytes(5).toString("hex");
    try {
      db.prepare("UPDATE channel_accounts SET landing_slug = ? WHERE id = ?").run(slug, accountId);
      return slug;
    } catch (error) {
      if (!/UNIQUE/i.test(String(error?.message || ""))) throw error;
    }
  }
  throw new Error("生成落地页地址失败，请重试");
}

function findBySlug(db, slug) {
  const clean = String(slug || "").trim().toLowerCase();
  if (!/^[a-z0-9]{6,32}$/.test(clean)) return null;
  return db.prepare("SELECT * FROM channel_accounts WHERE landing_slug = ?").get(clean) || null;
}

function landingUrl(origin, slug) {
  return `${String(origin || "").replace(/\/+$/, "")}/a/${slug}`;
}

function pageShell({ title, body, description = "" }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<style>
  :root { color-scheme: dark; --brand:#2f7dff; --ok:#25d366; }
  * { box-sizing: border-box; }
  html, body { margin:0; min-height:100%; }
  body {
    background: radial-gradient(120% 80% at 50% 0%, #16233a 0%, #0b1018 55%, #070a10 100%);
    color:#eef3fb; font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    display:flex; justify-content:center; padding:28px 18px 40px;
  }
  main { width:min(100%, 420px); text-align:center; }
  .brand { font-size:13px; letter-spacing:.32em; color:#7f93b3; text-transform:uppercase; }
  h1 { font-size:24px; line-height:1.35; margin:14px 0 6px; }
  .sub { color:#9db0cb; font-size:14px; margin:0 0 22px; }
  .card { background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.09); border-radius:22px; padding:20px; }
  .qr { width:100%; max-width:260px; border-radius:16px; background:#fff; padding:10px; display:block; margin:0 auto 6px; }
  .btn {
    display:block; margin-top:16px; padding:16px 20px; border-radius:16px; font-size:17px; font-weight:600;
    color:#fff; text-decoration:none; background:linear-gradient(135deg,#2f7dff,#1f5fd0);
    box-shadow:0 12px 30px rgba(47,125,255,.32);
  }
  .btn.wa { background:linear-gradient(135deg,#25d366,#149a4a); box-shadow:0 12px 30px rgba(37,211,102,.28); }
  .btn.fb { background:linear-gradient(135deg,#1877f2,#0d5bd1); box-shadow:0 12px 30px rgba(24,119,242,.28); }
  .tip { margin:18px 0 0; color:#8ba0bd; font-size:13px; }
  .tip b { color:#cfe0f7; }
</style>
</head>
<body>
<main>
  <div class="brand">ailis</div>
  ${body}
</main>
</body>
</html>`;
}

function renderLandingPage({ name, channelLabel, target, qrDataUrl }) {
  const channel = String(channelLabel || "在线客服");
  const buttonClass = /whatsapp/i.test(channel) ? "btn wa" : (/facebook/i.test(channel) ? "btn fb" : "btn");
  const body = `
  <h1>${escapeHtml(name || "在线客服")}</h1>
  <p class="sub">${escapeHtml(channel)} · 点击下面的按钮开始聊天</p>
  <div class="card">
    ${qrDataUrl ? `<img class="qr" src="${escapeHtml(qrDataUrl)}" alt="加好友二维码">` : ""}
    <a class="${buttonClass}" href="${escapeHtml(target)}" rel="noopener">打开 ${escapeHtml(channel)} 加好友</a>
  </div>
  <p class="tip">打开后点一下 <b>发送</b> 或 <b>开始</b>，我们才能收到你的消息。</p>`;
  return pageShell({ title: `${name || "在线客服"} · ${channel}`, body, description: `点击打开 ${channel} 联系我们` });
}

function renderMissingPage() {
  const body = `
  <h1>这个链接已经失效</h1>
  <p class="sub">请联系给你链接的客服，让他重新发一个。</p>`;
  return pageShell({ title: "链接已失效", body });
}

module.exports = {
  ensureSlug,
  findBySlug,
  landingUrl,
  renderLandingPage,
  renderMissingPage
};
