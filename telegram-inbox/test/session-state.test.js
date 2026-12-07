"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeStorageState } = require("../src/session-state");
const snapchat = require("../src/snapchat");
const facebook = require("../src/facebook");

const fail = (message, code) => {
  const error = new Error(message);
  error.code = code;
  throw error;
};

test("accepts a Cookie-Editor cookie array", () => {
  const state = normalizeStorageState([
    {
      domain: ".snapchat.com",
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
    { domain: ".snapchat.com", name: "sc-session", path: "/", session: true, value: "xyz" }
  ], fail);

  assert.equal(state.cookies.length, 2);
  assert.deepEqual(state.cookies[0], {
    name: "sc-a-user",
    value: "abc",
    domain: ".snapchat.com",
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
    cookies: [{ name: "a", value: "1", domain: ".snapchat.com", path: "/", expires: 100, httpOnly: false, secure: true, sameSite: "Lax" }],
    origins: [{ origin: "https://web.snapchat.com", localStorage: [{ name: "k", value: "v" }] }]
  };
  const state = normalizeStorageState(input, fail);
  assert.deepEqual(state.cookies, input.cookies);
  assert.deepEqual(state.origins, input.origins);
});

test("parses a JSON string and drops cookies without name or domain", () => {
  const state = normalizeStorageState('{"cookies":[{"name":"a","value":"1","domain":".snapchat.com"},{"name":"","value":"x","domain":".snapchat.com"}]}', fail);
  assert.equal(state.cookies.length, 1);
});

test("rejects empty payloads and broken JSON", () => {
  assert.throws(() => normalizeStorageState([], fail), /没有 cookies/);
  assert.throws(() => normalizeStorageState("{oops", fail), /不是合法的 JSON/);
  assert.throws(() => normalizeStorageState(null, fail), /内容为空/);
  assert.throws(() => normalizeStorageState([{ value: "x" }], fail), /没有有效的 cookie/);
});

test("snapchat and facebook services share the normalizer", () => {
  const cookies = [{ name: "sc-a-user", value: "abc", domain: ".snapchat.com", path: "/", secure: true }];
  assert.equal(snapchat.normalizeSessionState(cookies).cookies.length, 1);
  assert.equal(facebook.normalizeSessionState({ cookies }).cookies.length, 1);
  assert.throws(() => snapchat.normalizeSessionState([]), /没有 cookies/);
  assert.throws(() => facebook.normalizeSessionState("nope"), /不是合法的 JSON/);
});

test("availableMemoryMb 返回合理数值", () => {
  const { availableMemoryMb } = require("../src/system");
  const mb = availableMemoryMb();
  assert.equal(typeof mb, "number");
  assert.ok(mb > 0 && mb < 1024 * 1024);
});
