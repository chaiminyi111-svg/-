const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { getConversationById } = require("../src/store");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const {
  contentOf,
  createWhatsAppWebService,
  isPrivateJid,
  jidNumber,
  resetWaVersionCache,
  resolveWaVersion
} = require("../src/whatsapp-web");

function createFakeClient() {
  const handlers = new Map();
  const sent = [];
  const client = {
    user: { id: "me@s.whatsapp.net", name: "客服小号", phone: "8613900000000" },
    ev: {
      on(name, handler) {
        handlers.set(name, handler);
      }
    },
    async sendMessage(jid, content) {
      sent.push({ jid, content });
      return {
        key: { id: "OUT-" + sent.length },
        messageTimestamp: Math.floor(Date.now() / 1000)
      };
    },
    async requestPairingCode(phone) {
      client.lastPairingPhone = phone;
      return "ABCD1234";
    },
    async end() {},
    async logout() {}
  };
  return { client, handlers, sent };
}

function createTestContext(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waweb-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const config = {
    adminUsername: "admin",
    adminPassword: "Test-Pass-123",
    adminDisplayName: "管理员",
    autoAssign: false,
    agentMaxActive: 0,
    dataDir: dir,
    whatsappWebEnabled: options.enabled !== false,
    whatsappWebSessionPath: path.join(dir, "session")
  };
  bootstrapAdmin(db, config);
  const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
  const fake = createFakeClient();
  const events = [];
  const inbound = [];
  const service = createWhatsAppWebService({
    db,
    config,
    logger: createLogger("error"),
    broadcaster: event => events.push(event),
    hooks: { onInbound: event => inbound.push(event) },
    translate: null,
    mediaDownloader: options.mediaDownloader || null,
    clientFactory: async () => fake.client,
    authLoader: async () => ({ state: {}, saveCreds: async () => {} })
  });
  return {
    dir,
    db,
    config,
    admin,
    fake,
    events,
    inbound,
    service,
    cleanup() {
      try { db.close(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function flush() {
  await new Promise(resolve => setTimeout(resolve, 60));
}

test("WhatsApp Web helpers parse private JIDs and message types", () => {
  assert.equal(isPrivateJid("8613800000000@s.whatsapp.net"), true);
  assert.equal(isPrivateJid("123456@lid"), true);
  assert.equal(isPrivateJid("120363000000000000@g.us"), false);
  assert.equal(isPrivateJid("status@broadcast"), false);
  assert.equal(jidNumber("8613800000000@s.whatsapp.net"), "8613800000000");
  assert.equal(contentOf({ message: { conversation: "你好" } }).body, "你好");
  const image = contentOf({
    message: { imageMessage: { caption: "看图", mimetype: "image/png", fileLength: 12 } }
  });
  assert.equal(image.type, "photo");
  assert.equal(image.body, "看图");
  assert.equal(image.meta.media, "image");
  assert.equal(image.meta.mimeType, "image/png");
  assert.equal(contentOf({ message: { imageMessage: {} } }).body, "[图片]");
  assert.equal(contentOf({ message: { stickerMessage: {} } }).type, "sticker");
  assert.equal(contentOf({
    message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: "image/jpeg" } } } }
  }).type, "photo");
  assert.equal(contentOf({
    message: { ephemeralMessage: { message: { conversation: "临时消息" } } }
  }).body, "临时消息");
  assert.equal(contentOf({
    message: { deviceSentMessage: { message: { conversation: "手机自己发的" } } }
  }).body, "手机自己发的");
  assert.equal(contentOf({ message: { ptvMessage: {} } }).type, "video");
  assert.equal(contentOf({ message: { ptvMessage: {} } }).body, "[视频]");
  assert.equal(contentOf({ message: { pollCreationMessage: { name: "今晚去哪" } } }).body, "[投票] 今晚去哪");
  assert.equal(contentOf({ message: { eventMessage: { name: "见面会" } } }).body, "[活动] 见面会");
  assert.equal(contentOf({ message: { groupInviteMessage: { groupName: "群" } } }).body, "[群邀请]");
  assert.equal(
    contentOf({ message: { buttonsMessage: { contentText: "点这里" } } }).body,
    "[卡片] 点这里"
  );
  const unknown = contentOf({ message: { someFutureMessage: { a: 1 } } });
  assert.equal(unknown.type, "unknown");
  assert.equal(unknown.body, "[暂不支持的消息类型]");
  assert.equal(unknown.meta.rawType, "someFutureMessage");
});

test("WhatsApp Web reuses a stored session when Baileys leaves registered false", async () => {
  const ctx = createTestContext();
  try {
    fs.mkdirSync(ctx.config.whatsappWebSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(ctx.config.whatsappWebSessionPath, "creds.json"),
      JSON.stringify({
        registered: false,
        me: { id: "8617350578910:2@s.whatsapp.net", name: "Ricky" },
        account: { details: { platform: "smba" }, platform: "smba" }
      })
    );
    ctx.fake.client.user = { id: "8617350578910:2@s.whatsapp.net" };

    assert.equal(ctx.service.configured, true);
    await ctx.service.start();
    assert.equal(ctx.service.status().loginInProgress, true);

    ctx.fake.handlers.get("connection.update")({ connection: "open" });
    await flush();

    const connected = ctx.service.status();
    assert.equal(connected.running, true);
    assert.equal(connected.me.name, "Ricky");
    assert.equal(connected.me.phone, "8617350578910");
  } finally {
    ctx.cleanup();
  }
});

test("只要了配对码还没输的 session 不算登录，别拿它去连", async () => {
  const ctx = createTestContext();
  try {
    fs.mkdirSync(ctx.config.whatsappWebSessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(ctx.config.whatsappWebSessionPath, "creds.json"),
      JSON.stringify({
        registered: false,
        me: { id: "85246911728@s.whatsapp.net", name: "~" },
        pairingCode: "ABCD1234"
      })
    );
    assert.equal(ctx.service.configured, false, "配对码写进去的 me 不是真登录");
  } finally {
    ctx.cleanup();
  }
});

test("重连补推的老消息：照样计未读、推到前端，但不响铃、不派单、不喂 AI", async () => {
  const ctx = createTestContext();
  try {
    const twoHoursAgo = Math.floor(Date.now() / 1000) - 2 * 3600;
    const result = await ctx.service.ingestMessage({
      key: { remoteJid: "8613800000123@s.whatsapp.net", fromMe: false, id: "HIS-1" },
      pushName: "老客户",
      message: { conversation: "下午问过的那个多少钱" },
      messageTimestamp: twoHoursAgo
    }, { live: false });

    assert.equal(result.historical, true);
    assert.equal(ctx.inbound.length, 0, "历史消息不能触发 AI 自动回复");

    // 推给前端但不响铃：前端看到 meta.history 会跳过提示音
    const created = ctx.events.filter(event => event.type === "message.created");
    assert.equal(created.length, 1, "要推到前端，否则客服根本看不到漏掉的消息");
    assert.equal(created[0].message.meta.history, true);

    const conversation = ctx.db.prepare(
      "SELECT * FROM conversations WHERE telegram_chat_id = ?"
    ).get("waweb:8613800000123@s.whatsapp.net");
    assert.ok(conversation, "记录要留");
    assert.equal(conversation.unread_count, 1, "漏掉的消息必须计未读，客服才会看到红点");
    assert.equal(conversation.status, "open", "未回的客户消息要出现在待办列表里");
    assert.equal(conversation.assignee_id, null, "补录不自动派单，别占客服的接待名额");

    const stored = ctx.db.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? AND direction = 'in'"
    ).get(conversation.id);
    const meta = JSON.parse(stored.meta_json);
    assert.equal(meta.history, true);
    assert.equal(meta.historyVia, "append");
  } finally {
    ctx.cleanup();
  }
});

test("一批补录会提示前端「补推了 N 条」", async () => {
  const ctx = createTestContext();
  try {
    await ctx.service.beginLogin();
    ctx.fake.handlers.get("connection.update")({ connection: "open" });
    await flush();
    const upsert = ctx.fake.handlers.get("messages.upsert");
    assert.equal(typeof upsert, "function");
    const old = Math.floor(Date.now() / 1000) - 3 * 3600;
    await upsert({
      type: "append",
      messages: ["A", "B"].map((id, index) => ({
        key: { remoteJid: `8613800000${index}10@s.whatsapp.net`, fromMe: false, id: "BACK-" + id },
        pushName: "老客户" + id,
        message: { conversation: "之前发的" },
        messageTimestamp: old
      }))
    });
    await flush();
    const tip = ctx.events.find(event => event.type === "waweb.backfill");
    assert.ok(tip, "要给前端一个提示，别让人纳闷消息从哪冒出来的");
    assert.equal(tip.count, 2);
  } finally {
    ctx.cleanup();
  }
});

test("历史补录不会把会话顶到列表顶部", async () => {
  const ctx = createTestContext();
  try {
    const now = Math.floor(Date.now() / 1000);
    await ctx.service.ingestMessage({
      key: { remoteJid: "8613800000456@s.whatsapp.net", fromMe: false, id: "LIVE-1" },
      pushName: "在聊的客户",
      message: { conversation: "现在问一句" },
      messageTimestamp: now
    });
    const before = ctx.db.prepare(
      "SELECT * FROM conversations WHERE telegram_chat_id = ?"
    ).get("waweb:8613800000456@s.whatsapp.net");
    assert.equal(before.unread_count, 1);

    const old = await ctx.service.ingestMessage({
      key: { remoteJid: "8613800000456@s.whatsapp.net", fromMe: false, id: "OLD-1" },
      pushName: "在聊的客户",
      message: { conversation: "三小时前的老消息" },
      messageTimestamp: now - 3 * 3600
    }, { live: false });
    assert.equal(old.historical, true);

    const after = ctx.db.prepare(
      "SELECT * FROM conversations WHERE telegram_chat_id = ?"
    ).get("waweb:8613800000456@s.whatsapp.net");
    assert.equal(after.last_message_at, before.last_message_at, "列表位置按真实时间，不跳到最上面");
    assert.equal(after.last_message_preview, before.last_message_preview);
    assert.equal(ctx.inbound.length, 1, "只有实时那条喂了 AI");
  } finally {
    ctx.cleanup();
  }
});

test("超过保留期的历史消息直接丢掉，不建会话", async () => {
  const ctx = createTestContext();
  try {
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 24 * 3600;
    const result = await ctx.service.ingestMessage({
      key: { remoteJid: "8613800000999@s.whatsapp.net", fromMe: false, id: "ANCIENT-1" },
      pushName: "很久以前",
      message: { conversation: "上周的咨询" },
      messageTimestamp: weekAgo
    }, { live: false });
    assert.equal(result.skipped, "too_old");
    assert.equal(
      ctx.db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n,
      0,
      "太老的历史连会话都不建"
    );
  } finally {
    ctx.cleanup();
  }
});

test("WhatsApp Web QR login, inbound text, outbound reply and logout", async () => {
  const ctx = createTestContext();
  try {
    const initial = await ctx.service.beginLogin();
    assert.equal(initial.enabled, true);
    assert.equal(initial.loginInProgress, true);

    const onConnection = ctx.fake.handlers.get("connection.update");
    assert.equal(typeof onConnection, "function");
    onConnection({ qr: "2@test-qr-payload" });
    await flush();
    const pending = ctx.service.status();
    assert.match(pending.qr, /^data:image\/png;base64,/);
    assert.equal(pending.running, false);

    onConnection({ connection: "open" });
    await flush();
    const connected = ctx.service.status();
    assert.equal(connected.running, true);
    assert.equal(connected.loginInProgress, false);
    assert.equal(connected.me.name, "客服小号");

    const inbound = {
      key: {
        remoteJid: "8613800000000@s.whatsapp.net",
        fromMe: false,
        id: "IN-1"
      },
      pushName: "张三",
      message: { conversation: "你好，想咨询一下" },
      messageTimestamp: Math.floor(Date.now() / 1000)
    };
    const result = await ctx.service.ingestMessage(inbound);
    assert.equal(result.changed, true);

    const conversation = ctx.db.prepare(
      "SELECT * FROM conversations WHERE telegram_chat_id = ?"
    ).get("waweb:8613800000000@s.whatsapp.net");
    assert.ok(conversation);
    assert.equal(conversation.channel, "whatsapp_web");
    assert.equal(conversation.chat_type, "private");
    assert.equal(conversation.title, "张三");
    assert.equal(conversation.unread_count, 1);

    const stored = ctx.db.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? AND direction = 'in'"
    ).get(conversation.id);
    assert.equal(stored.body, "你好，想咨询一下");
    assert.equal(JSON.parse(stored.meta_json).via, "whatsapp_web");

    const duplicate = await ctx.service.ingestMessage(inbound);
    assert.equal(duplicate.duplicate, true);

    // 表情回应、撤回、群密钥分发这类协议负载不能落成一条「[暂不支持的消息类型]」
    for (const [id, message] of [
      ["IN-REACT", { reactionMessage: { text: "👍", key: { id: "IN-1" } } }],
      ["IN-REVOKE", { protocolMessage: { type: 0, key: { id: "IN-1" } } }],
      ["IN-SKDM", { senderKeyDistributionMessage: { groupId: "1" } }],
      ["IN-CTX", { messageContextInfo: { deviceListMetadataVersion: 2 } }]
    ]) {
      const skipped = await ctx.service.ingestMessage({
        key: { remoteJid: "8613800000000@s.whatsapp.net", fromMe: false, id },
        pushName: "张三",
        message,
        messageTimestamp: Math.floor(Date.now() / 1000)
      });
      assert.equal(skipped, null, id + " 应该被忽略");
    }
    const stillOne = ctx.db.prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?"
    ).get(conversation.id);
    assert.equal(stillOne.n, 1, "协议消息不该新增消息行");

    const reply = await ctx.service.sendReply(
      getConversationById(ctx.db, conversation.id),
      "你好，请说",
      ctx.admin,
      {}
    );
    assert.equal(reply.message.body, "你好，请说");
    assert.equal(ctx.fake.sent.length, 1);
    assert.equal(ctx.fake.sent[0].jid, "8613800000000@s.whatsapp.net");
    assert.deepEqual(ctx.fake.sent[0].content, { text: "你好，请说" });

    const outbound = ctx.db.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? AND direction = 'out'"
    ).get(conversation.id);
    assert.equal(outbound.delivery_status, "sent");
    assert.ok(ctx.events.some(event => event.type === "message.created"));

    const updateHandler = ctx.fake.handlers.get("messages.update");
    assert.equal(typeof updateHandler, "function");
    const receiptKey = {
      remoteJid: "8613800000000@s.whatsapp.net",
      fromMe: true,
      id: outbound.telegram_message_id
    };
    updateHandler([{ key: receiptKey, update: { status: 3, messageTimestamp: Math.floor(Date.now() / 1000) } }]);
    await flush();
    assert.equal(
      ctx.db.prepare("SELECT delivery_status FROM messages WHERE id = ?").get(outbound.id).delivery_status,
      "delivered"
    );
    updateHandler([{ key: receiptKey, update: { status: 4, messageTimestamp: Math.floor(Date.now() / 1000) } }]);
    await flush();
    assert.equal(
      ctx.db.prepare("SELECT delivery_status FROM messages WHERE id = ?").get(outbound.id).delivery_status,
      "read"
    );
    assert.ok(ctx.events.some(event => event.type === "message.status"));

    const mediaReply = await ctx.service.sendMedia(
      getConversationById(ctx.db, conversation.id),
      {
        buffer: Buffer.from("fake-image"),
        fileName: "paste.png",
        mimeType: "image/png",
        caption: "看图"
      },
      ctx.admin
    );
    assert.equal(mediaReply.message.type, "photo");
    assert.equal(mediaReply.message.body, "看图");
    assert.equal(mediaReply.message.deliveryStatus, "sent");
    assert.equal(mediaReply.message.meta.fileName, "paste.png");
    assert.ok(mediaReply.message.meta.localFile);
    assert.equal(ctx.fake.sent.at(-1).content.image.toString(), "fake-image");
    assert.equal(ctx.fake.sent.at(-1).content.caption, "看图");
    const storedMedia = ctx.db.prepare(
      "SELECT * FROM messages WHERE id = ?"
    ).get(mediaReply.message.id);
    assert.equal(storedMedia.message_type, "photo");
    const storedMeta = JSON.parse(storedMedia.meta_json);
    assert.equal(
      fs.readFileSync(path.join(ctx.dir, "outbound-media", storedMeta.localFile)).toString(),
      "fake-image"
    );

    const recalled = await ctx.service.deleteMessage(
      getConversationById(ctx.db, conversation.id),
      outbound
    );
    assert.equal(recalled.remote, true);
    assert.equal(ctx.fake.sent.at(-1).content.delete.id, outbound.telegram_message_id);

    fs.mkdirSync(ctx.config.whatsappWebSessionPath, { recursive: true });
    fs.writeFileSync(path.join(ctx.config.whatsappWebSessionPath, "creds.json"), "{}");
    const afterLogout = await ctx.service.logout();
    assert.equal(afterLogout.running, false);
    assert.equal(afterLogout.configured, false);
    assert.equal(fs.existsSync(ctx.config.whatsappWebSessionPath), false);
  } finally {
    ctx.cleanup();
  }
});

test("WhatsApp Web media upload is stored and served", async () => {
  const ctx = createTestContext({ mediaDownloader: async () => Buffer.from("inbound-png") });
  let server = null;
  try {
    await ctx.service.beginLogin();
    ctx.fake.handlers.get("connection.update")({ connection: "open" });
    await flush();

    await ctx.service.ingestMessage({
      key: {
        remoteJid: "8613800000000@s.whatsapp.net",
        fromMe: false,
        id: "IN-MEDIA"
      },
      pushName: "张三",
      message: { conversation: "在吗" },
      messageTimestamp: Math.floor(Date.now() / 1000)
    });
    const inboundMedia = await ctx.service.ingestMessage({
      key: {
        remoteJid: "8613800000000@s.whatsapp.net",
        fromMe: false,
        id: "IN-IMAGE"
      },
      pushName: "张三",
      message: {
        imageMessage: {
          caption: "收到图片",
          mimetype: "image/png",
          fileLength: 11
        }
      },
      messageTimestamp: Math.floor(Date.now() / 1000) + 1
    });
    assert.equal(inboundMedia.message.type, "photo");
    assert.equal(inboundMedia.message.body, "收到图片");
    assert.ok(inboundMedia.message.meta.localFile);

    const conversation = ctx.db.prepare(
      "SELECT * FROM conversations WHERE telegram_chat_id = ?"
    ).get("waweb:8613800000000@s.whatsapp.net");

    // 会话归谁谁才能回话：先分配给管理员自己
    ctx.db.prepare(
      "UPDATE conversations SET assignee_id = (SELECT id FROM users WHERE username = 'admin') WHERE id = ?"
    ).run(conversation.id);

    const app = createApp({
      db: ctx.db,
      config: {
        ...ctx.config,
        root: path.resolve(__dirname, ".."),
        publicOrigin: "",
        trustProxy: false,
        cookieSecure: false,
        sessionDays: 7,
        maxMessageLength: 4096,
        supportWhatsAppNumber: "",
        supportTelegramBot: "",
        supportTelegramUsername: ""
      },
      telegram: null,
      whatsapp: null,
      whatsappWeb: ctx.service,
      accounts: null,
      broadcaster: null,
      logger: createLogger("error"),
      translate: null,
      ai: null
    });
    server = await new Promise(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    const loginResponse = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: ctx.config.adminPassword })
    });
    assert.equal(loginResponse.status, 200);
    const cookie = loginResponse.headers.getSetCookie()[0].split(";")[0];

    const upload = await fetch(`${base}/api/conversations/${conversation.id}/media`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent("paste.png"),
        "x-file-type": "image/png",
        "x-caption": encodeURIComponent("图片说明")
      },
      body: Buffer.from("fake-png")
    });
    assert.equal(upload.status, 201);
    const uploaded = await upload.json();
    assert.equal(uploaded.message.type, "photo");
    assert.equal(uploaded.message.body, "图片说明");
    assert.ok(uploaded.message.meta.localFile);
    assert.equal(ctx.fake.sent.at(-1).content.image.toString(), "fake-png");

    const served = await fetch(`${base}/api/messages/${uploaded.message.id}/media`, {
      headers: { cookie }
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await served.arrayBuffer()).toString(), "fake-png");

    const inboundServed = await fetch(`${base}/api/messages/${inboundMedia.message.id}/media`, {
      headers: { cookie }
    });
    assert.equal(inboundServed.status, 200);
    assert.equal(inboundServed.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await inboundServed.arrayBuffer()).toString(), "inbound-png");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    ctx.cleanup();
  }
});

test("WhatsApp Web rejects login when the channel is disabled", async () => {
  const ctx = createTestContext({ enabled: false });
  try {
    await assert.rejects(
      () => ctx.service.beginLogin(),
      error => error.code === "NOT_CONFIGURED"
    );
    assert.equal(ctx.service.status().enabled, false);
  } finally {
    ctx.cleanup();
  }
});

test("WhatsApp Web ignores group, fromMe and broadcast messages", async () => {
  const ctx = createTestContext();
  try {
    await ctx.service.beginLogin();
    ctx.fake.handlers.get("connection.update")({ connection: "open" });
    await flush();

    const base = {
      message: { conversation: "hello" },
      messageTimestamp: Math.floor(Date.now() / 1000)
    };
    assert.equal(await ctx.service.ingestMessage({
      ...base,
      key: { remoteJid: "120363000000000000@g.us", fromMe: false, id: "G1" }
    }), null);
    assert.equal(await ctx.service.ingestMessage({
      ...base,
      key: { remoteJid: "8613800000000@s.whatsapp.net", fromMe: true, id: "M1" }
    }), null);
    assert.equal(await ctx.service.ingestMessage({
      ...base,
      key: { remoteJid: "status@broadcast", fromMe: false, id: "S1" }
    }), null);
    assert.equal(
      ctx.db.prepare("SELECT COUNT(*) AS c FROM conversations").get().c,
      0
    );
  } finally {
    ctx.cleanup();
  }
});

test("WhatsApp 个人号绑了代理时，连接走代理而不是直连", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waweb-proxy-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const config = {
    adminUsername: "admin",
    adminPassword: "Test-Pass-123",
    adminDisplayName: "管理员",
    dataDir: dir,
    whatsappWebEnabled: true,
    whatsappWebSessionPath: path.join(dir, "session")
  };
  bootstrapAdmin(db, config);

  const hits = [];
  const socks = net.createServer(socket => {
    hits.push(Date.now());
    socket.destroy();
  });
  await new Promise(resolve => socks.listen(0, "127.0.0.1", resolve));
  const proxyPort = socks.address().port;

  const service = createWhatsAppWebService({
    db,
    config,
    logger: createLogger("error"),
    broadcaster: () => {},
    translate: null,
    account: { id: 9, proxy_url: `socks5://user:pass@127.0.0.1:${proxyPort}` }
  });
  t.after(() => {
    try { socks.close(); } catch {}
    try { db.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await service.beginLogin().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 1500));

  assert.ok(hits.length > 0, "配置了代理就必须先连代理，不能直连 WhatsApp 服务器");

  // 对照组：没配代理时不应该碰这个端口
  const before = hits.length;
  const plain = createWhatsAppWebService({
    db,
    config: { ...config, whatsappWebSessionPath: path.join(dir, "session2") },
    logger: createLogger("error"),
    broadcaster: () => {},
    translate: null
  });
  await plain.beginLogin().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 1200));
  await plain.stop().catch(() => {});
  assert.equal(hits.length, before, "没配代理的号不会走代理");
});

test("WhatsApp 连接用线上最新 Web 版本，过期的内置版本会连不上", async () => {
  resetWaVersionCache();
  let fetchCount = 0;
  const baileys = {
    DEFAULT_CONNECTION_CONFIG: { version: [2, 3000, 1043857760] },
    async fetchLatestBaileysVersion() {
      fetchCount += 1;
      return { version: [2, 3000, 1058448691], isLatest: true };
    }
  };
  assert.deepEqual(await resolveWaVersion(baileys), [2, 3000, 1058448691]);
  assert.deepEqual(await resolveWaVersion(baileys), [2, 3000, 1058448691]);
  assert.equal(fetchCount, 1, "同一进程内只查一次，别每次重连都打网络");
});

test("查不到线上版本时退回包里自带的，也不会抛错", async () => {
  resetWaVersionCache();
  const withDefault = {
    DEFAULT_CONNECTION_CONFIG: { version: [2, 3000, 1043857760] },
    async fetchLatestBaileysVersion() {
      throw new Error("network down");
    }
  };
  assert.deepEqual(await resolveWaVersion(withDefault), [2, 3000, 1043857760]);

  resetWaVersionCache();
  assert.equal(await resolveWaVersion({}), undefined, "啥都没有就别传 version，让库自己决定");
});

test("手机号配对码：能出码，号码去符号，短号直接拒", async () => {
  const ctx = createTestContext();
  try {
    // 真机上要等握手出码后才能要配对码，这里照实模拟
    const pending = ctx.service.requestPairingCode("+852 4691 1728");
    await flush();
    ctx.fake.handlers.get("connection.update")({ qr: "2@handshake" });
    const result = await pending;
    assert.equal(result.code, "ABCD1234");
    assert.equal(result.phone, "85246911728");
    assert.equal(ctx.fake.client.lastPairingPhone, "85246911728", "传给 WhatsApp 的号码要纯数字");
    assert.equal(ctx.service.status().pairingCode.code, "ABCD1234", "前端靠 status 显示配对码");

    await assert.rejects(
      () => ctx.service.requestPairingCode("123"),
      /手机号要带国家码/
    );
  } finally {
    await ctx.service.stop();
    ctx.cleanup();
  }
});
