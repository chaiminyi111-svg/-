"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeStorageState } = require("../src/session-state");
const facebook = require("../src/facebook");

const fail = (message, code) => {
  const error = new Error(message);
  error.code = code;
  throw error;
};

test("accepts a Cookie-Editor cookie array", () => {
  const state = normalizeStorageState([
    {
      domain: ".facebook.com",
      expirationDate: 1893456000.5,
      hostOnly: false,
      httpOnly: true,
      name: "sc-a-user",
      path: "/",
      sameSite: "no_restriction",
      secure: true,
      session: false,
      storeId: "0",
      value: "abc"
    },
    { domain: ".facebook.com", name: "c_user", path: "/", session: true, value: "xyz" }
  ], fail);

  assert.equal(state.cookies.length, 2);
  assert.deepEqual(state.cookies[0], {
    name: "sc-a-user",
    value: "abc",
    domain: ".facebook.com",
    path: "/",
    expires: 1893456000,
    httpOnly: true,
    secure: true,
    sameSite: "None"
  });
  assert.equal(state.cookies[1].expires, -1);
  assert.equal(state.cookies[1].sameSite, "Lax");
  assert.deepEqual(state.origins, []);
});

test("keeps Playwright storage state untouched", () => {
  const input = {
    cookies: [{ name: "a", value: "1", domain: ".facebook.com", path: "/", expires: 100, httpOnly: false, secure: true, sameSite: "Lax" }],
    origins: [{ origin: "https://web.facebook.com", localStorage: [{ name: "k", value: "v" }] }]
  };
  const state = normalizeStorageState(input, fail);
  assert.deepEqual(state.cookies, input.cookies);
  assert.deepEqual(state.origins, input.origins);
});

test("parses a JSON string and drops cookies without name or domain", () => {
  const state = normalizeStorageState('{"cookies":[{"name":"a","value":"1","domain":".facebook.com"},{"name":"","value":"x","domain":".facebook.com"}]}', fail);
  assert.equal(state.cookies.length, 1);
});

test("rejects empty payloads and broken JSON", () => {
  assert.throws(() => normalizeStorageState([], fail), /没有 cookies/);
  assert.throws(() => normalizeStorageState("{oops", fail), /不是合法的 JSON/);
  assert.throws(() => normalizeStorageState(null, fail), /内容为空/);
  assert.throws(() => normalizeStorageState([{ value: "x" }], fail), /没有有效的 cookie/);
});

test("facebook 服务用统一的 storageState 归一化", () => {
  const cookies = [{ name: "c_user", value: "abc", domain: ".facebook.com", path: "/", secure: true }];
  assert.equal(facebook.normalizeSessionState(cookies).cookies.length, 1);
  assert.equal(facebook.normalizeSessionState({ cookies }).cookies.length, 1);
  assert.throws(() => facebook.normalizeSessionState([]), /没有 cookies/);
  assert.throws(() => facebook.normalizeSessionState("nope"), /不是合法的 JSON/);
});

test("availableMemoryMb 返回合理数值", () => {
  const { availableMemoryMb } = require("../src/system");
  const mb = availableMemoryMb();
  assert.equal(typeof mb, "number");
  assert.ok(mb > 0 && mb < 1024 * 1024);
});
