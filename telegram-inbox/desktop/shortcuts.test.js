const test = require("node:test");
const assert = require("node:assert/strict");

const { isReloadShortcut } = require("./shortcuts");

test("F5 and Ctrl+R reload, Shift variants force reload", () => {
  assert.equal(isReloadShortcut({ type: "keyDown", key: "F5" }), "reload");
  assert.equal(isReloadShortcut({ type: "keyDown", key: "F5", shift: true }), "force");
  assert.equal(isReloadShortcut({ type: "keyDown", key: "r", control: true }), "reload");
  assert.equal(isReloadShortcut({ type: "keyDown", key: "R", control: true, shift: true }), "force");
  assert.equal(isReloadShortcut({ type: "keyDown", key: "r", meta: true }), "reload");
});

test("other keys and keyUp events are ignored", () => {
  assert.equal(isReloadShortcut({ type: "keyDown", key: "r" }), "");
  assert.equal(isReloadShortcut({ type: "keyDown", key: "a", control: true }), "");
  assert.equal(isReloadShortcut({ type: "keyUp", key: "F5" }), "");
  assert.equal(isReloadShortcut(null), "");
});
