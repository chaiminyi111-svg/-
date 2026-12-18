"use strict";

// 每个账号可以挂一条自己的出口代理。香港登过的号走香港 IP，
// 新加坡登过的号走新加坡 IP，别让所有号共用服务器那一个机房 IP。
const https = require("node:https");

class ProxyError extends Error {
  constructor(message, code = "INVALID_PROXY") {
    super(message);
    this.name = "ProxyError";
    this.code = code;
  }
}

const PROTOCOLS = new Set(["socks5", "socks5h", "socks4", "http", "https"]);
const DEFAULT_PORTS = { socks5: 1080, socks5h: 1080, socks4: 1080, http: 8080, https: 8443 };
const EGRESS_ENDPOINTS = ["https://ipinfo.io/json", "https://api.ipify.org?format=json"];

function parseProxyUrl(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const withScheme = /^[a-z0-9+.-]+:\/\//i.test(text) ? text : `socks5://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ProxyError("代理地址格式不对，应该像 socks5://用户名:密码@1.2.3.4:1080");
  }
  const protocol = url.protocol.replace(":", "").toLowerCase();
  if (!PROTOCOLS.has(protocol)) {
    throw new ProxyError(`不支持的代理协议 ${protocol}，支持 socks5 / socks4 / http / https`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new ProxyError("代理地址里没有主机名");
  const port = Number(url.port || DEFAULT_PORTS[protocol]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new ProxyError("代理端口不对");
  }
  const username = decodeURIComponent(url.username || "");
  const password = decodeURIComponent(url.password || "");
  return {
    protocol,
    host,
    port,
    username,
    password,
    server: `${protocol}://${url.hostname}:${port}`,
    auth: Boolean(username || password)
  };
}

function maskProxyUrl(raw) {
  const parsed = parseProxyUrl(raw);
  if (!parsed) return "";
  const host = parsed.host.includes(":") ? `[${parsed.host}]` : parsed.host;
  return parsed.auth
    ? `${parsed.protocol}://${parsed.username}:***@${host}:${parsed.port}`
    : `${parsed.protocol}://${host}:${parsed.port}`;
}

function toPlaywrightProxy(parsed) {
  if (!parsed) return undefined;
  const proxy = { server: parsed.server };
  if (parsed.username) proxy.username = parsed.username;
  if (parsed.password) proxy.password = parsed.password;
  return proxy;
}

// teleproto 的 proxy 只认 socks，http 代理得在系统层解决
function toTelegramProxy(parsed) {
  if (!parsed) return undefined;
  if (parsed.protocol !== "socks5" && parsed.protocol !== "socks5h" && parsed.protocol !== "socks4") {
    throw new ProxyError("Telegram 个人号只支持 socks5 / socks4 代理，请换一个 socks 代理");
  }
  const proxy = {
    ip: parsed.host,
    port: parsed.port,
    socksType: parsed.protocol === "socks4" ? 4 : 5
  };
  if (parsed.username) proxy.username = parsed.username;
  if (parsed.password) proxy.password = parsed.password;
  return proxy;
}

// 账号密码只能靠 URL 里的 userinfo 传，socks-proxy-agent / https-proxy-agent
// 的第二个参数 options 在字符串形式下不认 userId/username
function proxyUrlWithAuth(parsed) {
  const host = parsed.host.includes(":") ? `[${parsed.host}]` : parsed.host;
  const auth = parsed.auth
    ? `${encodeURIComponent(parsed.username)}:${encodeURIComponent(parsed.password)}@`
    : "";
  return `${parsed.protocol}://${auth}${host}:${parsed.port}`;
}

function loadAgents(parsed) {
  const url = proxyUrlWithAuth(parsed);
  const socks = parsed.protocol.startsWith("socks");
  const name = socks ? "socks-proxy-agent" : "https-proxy-agent";
  let mod;
  try {
    mod = require(name);
  } catch (error) {
    if (error?.code !== "MODULE_NOT_FOUND") throw error;
    throw new ProxyError(`服务器缺少代理依赖 ${name}，请在服务器执行 npm install ${name}`, "MISSING_DEPENDENCY");
  }
  const Agent = socks ? mod.SocksProxyAgent : mod.HttpsProxyAgent;
  if (typeof Agent !== "function") {
    throw new ProxyError(`代理依赖 ${name} 版本不对（没有导出 Agent），请重装`, "MISSING_DEPENDENCY");
  }
  const agent = new Agent(url);
  return { agent, fetchAgent: agent };
}

function requestJson(url, agent, timeoutMs) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const req = https.get(url, {
      agent,
      timeout: timeoutMs,
      headers: { "user-agent": "ailis-proxy-check", accept: "application/json" }
    }, res => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new ProxyError(`出口查询返回 ${res.statusCode}`, "EGRESS_BAD_STATUS"));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => {
        body += chunk;
        if (body.length > 64 * 1024) req.destroy(new ProxyError("出口查询返回内容过大", "EGRESS_BAD_BODY"));
      });
      res.on("end", () => {
        try {
          resolve({ data: JSON.parse(body), latencyMs: Date.now() - started });
        } catch {
          reject(new ProxyError("出口查询返回的不是 JSON", "EGRESS_BAD_BODY"));
        }
      });
    });
    req.on("timeout", () => req.destroy(new ProxyError("代理连接超时，检查地址端口和账号密码", "TIMEOUT")));
    req.on("error", error => {
      if (error instanceof ProxyError) return reject(error);
      const raw = String(error?.code || error?.message || "");
      if (/authentication/i.test(String(error?.message || ""))) {
        return reject(new ProxyError("代理账号或密码不对，检查用户名密码", "PROXY_AUTH"));
      }
      if (/ECONNREFUSED/.test(raw)) {
        return reject(new ProxyError("代理端口连不上（ECONNREFUSED），检查地址和端口", "PROXY_UNREACHABLE"));
      }
      if (/ENOTFOUND|EAI_AGAIN/.test(raw)) {
        return reject(new ProxyError("代理域名解析不了（ENOTFOUND），检查地址", "PROXY_UNREACHABLE"));
      }
      if (/ETIMEDOUT|ETIMEOUT/.test(raw)) {
        return reject(new ProxyError("连代理超时，检查网络和端口", "TIMEOUT"));
      }
      reject(new ProxyError(`代理请求失败（${raw || error.message}）`, "PROXY_UNREACHABLE"));
    });
  });
}

// 通过代理访问一个查出口 IP 的接口，确认这条代理真的能用，并记下出口落在哪
async function testProxy(input, { timeoutMs = 10000 } = {}) {
  if (!input) return { ok: false, error: "没有配置代理" };
  const parsed = typeof input === "string" ? parseProxyUrl(input) : input;
  const { agent } = loadAgents(parsed);
  let lastError = null;
  for (const url of EGRESS_ENDPOINTS) {
    try {
      const { data, latencyMs } = await requestJson(url, agent, timeoutMs);
      const ip = String(data.ip || data.query || "").trim();
      if (!ip) {
        lastError = new ProxyError("出口查询没有返回 IP", "EGRESS_BAD_BODY");
        continue;
      }
      return {
        ok: true,
        ip,
        country: String(data.country || "").trim(),
        city: String(data.city || data.region || "").trim(),
        org: String(data.org || "").trim(),
        latencyMs
      };
    } catch (error) {
      lastError = error;
    }
  }
  return { ok: false, error: lastError?.message || "代理检测失败", code: lastError?.code || "PROXY_UNREACHABLE" };
}

// Chromium 不支持带账号密码的 SOCKS5（Playwright 会直接报
// "Browser does not support socks5 proxy authentication"），
// 所以这种代理在本地开一个不需要认证的 HTTP CONNECT 小桥，浏览器连本地桥。
function needsBridge(parsed) {
  return Boolean(parsed) && parsed.protocol.startsWith("socks") && parsed.auth;
}

async function openUpstream(parsed, host, port, timeoutMs) {
  if (parsed.protocol.startsWith("socks")) {
    const { SocksClient } = require("socks");
    const { socket } = await SocksClient.createConnection({
      proxy: {
        host: parsed.host,
        port: parsed.port,
        type: parsed.protocol === "socks4" ? 4 : 5,
        userId: parsed.username || undefined,
        password: parsed.password || undefined
      },
      command: "connect",
      destination: { host, port },
      timeout: timeoutMs
    });
    return socket;
  }
  return new Promise((resolve, reject) => {
    const http = require("node:http");
    const auth = parsed.auth
      ? "Basic " + Buffer.from(`${parsed.username}:${parsed.password}`).toString("base64")
      : "";
    const req = http.request({
      host: parsed.host,
      port: parsed.port,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers: auth ? { "proxy-authorization": auth } : {},
      timeout: timeoutMs
    });
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new ProxyError(`上游代理拒绝连接（HTTP ${res.statusCode}）`, "PROXY_REFUSED"));
        return;
      }
      resolve(socket);
    });
    req.on("timeout", () => req.destroy(new ProxyError("上游代理连接超时", "TIMEOUT")));
    req.on("error", error => reject(new ProxyError(`上游代理连接失败（${error.message}）`, "PROXY_UNREACHABLE")));
    req.end();
  });
}

function createBridge(parsed, { timeoutMs = 15000 } = {}) {
  const http = require("node:http");
  const server = http.createServer((req, res) => {
    res.writeHead(405, { connection: "close" });
    res.end();
  });
  server.on("connect", async (req, clientSocket, head) => {
    const target = String(req.url || "");
    const index = target.lastIndexOf(":");
    const host = index > 0 ? target.slice(0, index).replace(/^\[|\]$/g, "") : "";
    const port = Number(index > 0 ? target.slice(index + 1) : 0);
    if (!host || !port) {
      clientSocket.destroy();
      return;
    }
    try {
      const upstream = await openUpstream(parsed, host, port, timeoutMs);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      const destroy = () => {
        upstream.destroy();
        clientSocket.destroy();
      };
      upstream.on("error", destroy);
      clientSocket.on("error", destroy);
      upstream.on("close", destroy);
      clientSocket.on("close", destroy);
    } catch {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => server.close(() => done()))
      });
    });
  });
}

// 给浏览器用的代理配置：能直连就直连，需要认证的 socks 走本地桥
async function browserProxyFor(raw) {
  const parsed = parseProxyUrl(raw);
  if (!parsed) return { proxy: undefined, bridge: null };
  if (needsBridge(parsed)) {
    const bridge = await createBridge(parsed);
    return { proxy: { server: bridge.server }, bridge };
  }
  return { proxy: toPlaywrightProxy(parsed), bridge: null };
}

module.exports = {
  ProxyError,
  parseProxyUrl,
  maskProxyUrl,
  toPlaywrightProxy,
  toTelegramProxy,
  loadAgents,
  testProxy,
  needsBridge,
  createBridge,
  browserProxyFor
};
