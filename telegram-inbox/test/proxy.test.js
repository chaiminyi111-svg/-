const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");

const proxySupport = require("../src/proxy");

// 极简 SOCKS5 服务端（只实现 CONNECT + 用户名密码），用来验证代理链路真的能通
function startSocksServer({ user = "u", pass = "p" } = {}) {
  const server = net.createServer(socket => {
    let stage = "greeting";
    let buffer = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === "greeting") {
        if (buffer.length < 2) return;
        const methods = buffer.subarray(2, 2 + buffer[1]);
        buffer = buffer.subarray(2 + buffer[1]);
        if (!methods.includes(2)) {
          socket.end(Buffer.from([5, 0xff]));
          return;
        }
        socket.write(Buffer.from([5, 2]));
        stage = "auth";
      }
      if (stage === "auth") {
        if (buffer.length < 2) return;
        const ulen = buffer[1];
        if (buffer.length < 2 + ulen + 1) return;
        const username = buffer.subarray(2, 2 + ulen).toString();
        const plen = buffer[2 + ulen];
        if (buffer.length < 3 + ulen + plen) return;
        const password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString();
        buffer = buffer.subarray(3 + ulen + plen);
        if (username !== user || password !== pass) {
          socket.end(Buffer.from([1, 1]));
          return;
        }
        socket.write(Buffer.from([1, 0]));
        stage = "request";
      }
      if (stage === "request") {
        if (buffer.length < 5) return;
        const atyp = buffer[3];
        let host;
        let offset;
        if (atyp === 1) {
          host = [...buffer.subarray(4, 8)].join(".");
          offset = 8;
        } else if (atyp === 3) {
          const len = buffer[4];
          host = buffer.subarray(5, 5 + len).toString();
          offset = 5 + len;
        } else {
          socket.destroy();
          return;
        }
        const port = buffer.readUInt16BE(offset);
        stage = "tunnel";
        const upstream = net.connect(port, host, () => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on("error", () => socket.destroy());
      }
    });
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function startEchoServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ip: "203.0.113.7", country: "HK", city: "Hong Kong" }));
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function getThroughAgent(url, agent) {
  return new Promise((resolve, reject) => {
    http.get(url, { agent }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve(body));
    }).on("error", reject);
  });
}

test("parseProxyUrl 支持常见写法并补默认端口", () => {
  const socks = proxySupport.parseProxyUrl("socks5://alice:p%40ss@1.2.3.4:1080");
  assert.equal(socks.protocol, "socks5");
  assert.equal(socks.host, "1.2.3.4");
  assert.equal(socks.port, 1080);
  assert.equal(socks.username, "alice");
  assert.equal(socks.password, "p@ss", "密码里的转义要解开");

  const bare = proxySupport.parseProxyUrl("1.2.3.4:9050");
  assert.equal(bare.protocol, "socks5", "不写协议默认按 socks5 处理");
  assert.equal(bare.port, 9050);

  const httpProxy = proxySupport.parseProxyUrl("http://hk.example.com");
  assert.equal(httpProxy.port, 8080, "http 代理默认 8080");

  assert.equal(proxySupport.parseProxyUrl("   "), null, "空串等于没配代理");
});

test("parseProxyUrl 拒绝不支持的协议和坏地址", () => {
  assert.throws(() => proxySupport.parseProxyUrl("ftp://1.2.3.4:21"), /不支持的代理协议/);
  assert.throws(() => proxySupport.parseProxyUrl("socks5://1.2.3.4:0"), /代理端口不对/);
});

test("maskProxyUrl 打码密码，后台列表不暴露明文", () => {
  assert.equal(proxySupport.maskProxyUrl("socks5://alice:secret@1.2.3.4:1080"), "socks5://alice:***@1.2.3.4:1080");
  assert.equal(proxySupport.maskProxyUrl("socks5://1.2.3.4:1080"), "socks5://1.2.3.4:1080");
});

test("toPlaywrightProxy 与 toTelegramProxy 的字段映射", () => {
  const parsed = proxySupport.parseProxyUrl("socks5://alice:secret@1.2.3.4:1080");
  assert.deepEqual(proxySupport.toPlaywrightProxy(parsed), {
    server: "socks5://1.2.3.4:1080",
    username: "alice",
    password: "secret"
  });
  assert.deepEqual(proxySupport.toTelegramProxy(parsed), {
    ip: "1.2.3.4",
    port: 1080,
    socksType: 5,
    username: "alice",
    password: "secret"
  });
  const httpProxy = proxySupport.parseProxyUrl("http://1.2.3.4:8080");
  assert.throws(() => proxySupport.toTelegramProxy(httpProxy), /只支持 socks5/);
  assert.equal(proxySupport.toPlaywrightProxy(null), undefined);
});

test("带账号密码的 socks 代理会被识别成需要本地桥", () => {
  assert.equal(proxySupport.needsBridge(proxySupport.parseProxyUrl("socks5://u:p@1.2.3.4:1080")), true);
  assert.equal(proxySupport.needsBridge(proxySupport.parseProxyUrl("socks5://1.2.3.4:1080")), false);
  assert.equal(proxySupport.needsBridge(proxySupport.parseProxyUrl("http://u:p@1.2.3.4:8080")), false);
});

test("代理 agent 能真的穿过 socks5（含用户名密码）", async t => {
  const socks = await startSocksServer();
  const echo = await startEchoServer();
  t.after(() => {
    socks.server.close();
    echo.server.close();
  });

  const parsed = proxySupport.parseProxyUrl(`socks5://u:p@127.0.0.1:${socks.port}`);
  const { agent } = proxySupport.loadAgents(parsed);
  const body = await getThroughAgent(`http://127.0.0.1:${echo.port}/`, agent);
  assert.match(body, /203\.0\.113\.7/, "请求应该经代理转发到目标");

  const wrong = proxySupport.loadAgents(proxySupport.parseProxyUrl(`socks5://u:bad@127.0.0.1:${socks.port}`));
  await assert.rejects(
    () => getThroughAgent(`http://127.0.0.1:${echo.port}/`, wrong.agent),
    /Authentication|Socks5/i,
    "密码不对必须失败，不能静默直连"
  );
});

test("本地桥能把浏览器的 CONNECT 转给带密码的 socks5", async t => {
  const socks = await startSocksServer();
  const echo = await startEchoServer();
  const bridge = await proxySupport.createBridge(
    proxySupport.parseProxyUrl(`socks5://u:p@127.0.0.1:${socks.port}`)
  );
  t.after(async () => {
    await bridge.close();
    socks.server.close();
    echo.server.close();
  });

  const body = await new Promise((resolve, reject) => {
    const port = Number(new URL(bridge.server).port);
    const req = http.request({
      host: "127.0.0.1",
      port,
      method: "CONNECT",
      path: `127.0.0.1:${echo.port}`
    });
    req.on("connect", (res, socket) => {
      assert.equal(res.statusCode, 200);
      socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${echo.port}\r\nConnection: close\r\n\r\n`);
      let data = "";
      socket.on("data", chunk => { data += chunk; });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
  assert.match(body, /203\.0\.113\.7/);
});

test("browserProxyFor：socks 带密码走桥，其余直连", async t => {
  const socks = await startSocksServer();
  t.after(() => socks.server.close());

  const bridged = await proxySupport.browserProxyFor(`socks5://u:p@127.0.0.1:${socks.port}`);
  assert.ok(bridged.bridge, "需要认证的 socks 要起本地桥");
  assert.match(bridged.proxy.server, /^http:\/\/127\.0\.0\.1:\d+$/);
  await bridged.bridge.close();

  const direct = await proxySupport.browserProxyFor("socks5://127.0.0.1:1080");
  assert.equal(direct.bridge, null);
  assert.deepEqual(direct.proxy, { server: "socks5://127.0.0.1:1080" });

  const none = await proxySupport.browserProxyFor("");
  assert.equal(none.proxy, undefined);
  assert.equal(none.bridge, null);
});

test("testProxy 直接吃地址字符串，坏协议照样报错", async () => {
  await assert.rejects(() => proxySupport.testProxy("ftp://1.2.3.4:21"), /不支持的代理协议/);
  const empty = await proxySupport.testProxy("");
  assert.equal(empty.ok, false);
});
