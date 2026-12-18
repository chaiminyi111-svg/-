const fs = require("node:fs");
const { once } = require("node:events");
const { Readable } = require("node:stream");

const ATTEMPTS = 6;
const ATTEMPT_TIMEOUT_MS = 10 * 60 * 1000;
const RETRY_DELAY_MS = 1500;

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 国际线路下 150MB 一次拉完基本不可能，断了就从断点续传，别从 0 重来
async function downloadToFile(url, filePath, options = {}) {
  const attempts = options.attempts || ATTEMPTS;
  const timeoutMs = options.timeoutMs || ATTEMPT_TIMEOUT_MS;
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const startAt = fileSize(filePath);
    try {
      const headers = startAt > 0 ? { range: `bytes=${startAt}-` } : {};
      const response = await fetch(url, {
        redirect: "follow",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (response.status === 416) {
        return { bytes: fileSize(filePath), attempts: attempt };
      }
      if (!response.ok || !response.body) {
        throw new Error(`下载失败：HTTP ${response.status}`);
      }
      const resumed = startAt > 0 && response.status === 206;
      const offset = resumed ? startAt : 0;
      const expected = Number(response.headers.get("content-length") || 0) + offset;
      // 手动写盘而不是 pipeline：断线时已经落盘的字节要留着，下次好续传
      const out = fs.createWriteStream(filePath, { flags: resumed ? "a" : "w" });
      try {
        for await (const chunk of Readable.fromWeb(response.body)) {
          if (!out.write(chunk)) await once(out, "drain");
        }
      } finally {
        await new Promise(resolve => out.end(resolve));
      }
      const size = fileSize(filePath);
      if (!expected || size >= expected) {
        return { bytes: size, attempts: attempt };
      }
      lastError = new Error(`连接中断（${size}/${expected} 字节）`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await sleep(RETRY_DELAY_MS * attempt);
  }
  throw lastError || new Error("下载失败");
}

module.exports = { downloadToFile, fileSize };
