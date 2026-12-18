const assert = require("node:assert/strict");
const test = require("node:test");
const { isNewerVersion, resolveUpdateUrl } = require("./update");

test("compares desktop versions", () => {
  assert.equal(isNewerVersion("1.1.0", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.1", "1.0.0"), true);
  assert.equal(isNewerVersion("1.0.0", "1.0.0"), false);
  assert.equal(isNewerVersion("1.0", "1.0.0"), false);
  assert.equal(isNewerVersion("0.9.9", "1.0.0"), false);
});

test("resolves relative update urls", () => {
  assert.equal(
    resolveUpdateUrl({ url: "/downloads/ailis-agent.zip" }, "https://ailis.cc.cd"),
    "https://ailis.cc.cd/downloads/ailis-agent.zip"
  );
  assert.equal(
    resolveUpdateUrl({ url: "https://example.com/a.zip" }, "https://ailis.cc.cd"),
    "https://example.com/a.zip"
  );
  assert.equal(resolveUpdateUrl({}, "https://ailis.cc.cd"), "");
});
