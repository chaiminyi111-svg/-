"use strict";

const fs = require("node:fs");
const os = require("node:os");

// os.freemem() 不含可回收缓存，判断"能不能再起一个浏览器"要看 MemAvailable
function availableMemoryMb() {
  try {
    const info = fs.readFileSync("/proc/meminfo", "utf8");
    const match = info.match(/^MemAvailable:\s+(\d+) kB/m);
    if (match) return Math.round(Number(match[1]) / 1024);
  } catch {}
  return Math.round(os.freemem() / 1024 / 1024);
}

module.exports = { availableMemoryMb };
