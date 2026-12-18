const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { createLogger } = require("../src/util");
const { createTelegramUserService } = require("../src/telegram-user");

// 绑了代理的飞机号必须从代理出去；teleproto 的 proxy 选项不生效就会直连 DC
test("Telegram 个人号绑了代理时，MTProto 连接走代理", async t => {
  const hits = [];
  const socks = net.createServer(socket => {
    hits.push(Date.now());
    socket.destroy();
  });
  await new Promise(resolve => socks.listen(0, "127.0.0.1", resolve));
  const proxyPort = socks.address().port;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-proxy-"));
  const sessionPath = path.join(dir, "session");
  fs.mkdirSync(sessionPath, { recursive: true });
  fs.writeFileSync(path.join(sessionPath, "key_dc1.txt"), "{}");
  const db = openDatabase(path.join(dir, "inbox.db"));
  t.after(() => {
    try { socks.close(); } catch {}
    try { db.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const service = createTelegramUserService({
    db,
    config: {
      telegramUserEnabled: true,
      telegramUserApiId: 12345,
      telegramUserApiHash: "0123456789abcdef0123456789abcdef",
      telegramUserSessionPath: sessionPath
    },
    logger: createLogger("error"),
    account: {
      id: 3,
      session_path: sessionPath,
      proxy_url: `socks5://user:pass@127.0.0.1:${proxyPort}`
    }
  });

  service.beginLogin().catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 2000));
  await service.stop().catch(() => {});
  assert.ok(hits.length > 0, "配置了代理就必须先连代理");
});
