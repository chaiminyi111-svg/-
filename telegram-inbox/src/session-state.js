"use strict";

// 浏览器登录状态归一化：既吃 Playwright 的 storage-state.json，
// 也吃 Cookie-Editor / EditThisCookie 导出的 cookies 数组。
const SAME_SITE = {
  strict: "Strict",
  lax: "Lax",
  none: "None",
  no_restriction: "None",
  unspecified: "Lax"
};

const MAX_COOKIES = 2000;

function toSameSite(value) {
  const key = String(value || "").trim().toLowerCase();
  return SAME_SITE[key] || "Lax";
}

function toExpires(cookie) {
  const raw = cookie.expires ?? cookie.expirationDate ?? cookie.expiry;
  if (raw === undefined || raw === null || raw === -1 || cookie.session) return -1;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.floor(value) : -1;
}

function normalizeCookie(cookie) {
  if (!cookie || typeof cookie !== "object") return null;
  const name = String(cookie.name ?? "").trim();
  const domain = String(cookie.domain ?? "").trim();
  if (!name || !domain) return null;
  return {
    name,
    value: String(cookie.value ?? ""),
    domain,
    path: String(cookie.path || "/"),
    expires: toExpires(cookie),
    httpOnly: Boolean(cookie.httpOnly),
    secure: Boolean(cookie.secure),
    sameSite: toSameSite(cookie.sameSite)
  };
}

function cookieListFrom(state) {
  if (Array.isArray(state)) return state;
  if (Array.isArray(state?.cookies)) return state.cookies;
  if (Array.isArray(state?.storageState?.cookies)) return state.storageState.cookies;
  return [];
}

function normalizeStorageState(input, fail) {
  let state = input;
  if (typeof state === "string") {
    try {
      state = JSON.parse(state);
    } catch {
      fail("登录状态不是合法的 JSON", "INVALID_INPUT");
    }
  }
  if (!state || typeof state !== "object") {
    fail("登录状态内容为空", "INVALID_INPUT");
  }
  const raw = cookieListFrom(state);
  if (!raw.length) {
    fail("登录状态里没有 cookies，可能没有登录成功", "INVALID_INPUT");
  }
  if (raw.length > MAX_COOKIES) {
    fail("登录状态异常（cookies 过多）", "INVALID_INPUT");
  }
  const cookies = raw.map(normalizeCookie).filter(Boolean);
  if (!cookies.length) {
    fail("登录状态里没有有效的 cookie（缺少 name 或 domain）", "INVALID_INPUT");
  }
  const origins = Array.isArray(state?.origins)
    ? state.origins
    : Array.isArray(state?.storageState?.origins) ? state.storageState.origins : [];
  return { cookies, origins };
}

module.exports = { normalizeStorageState, normalizeCookie };
