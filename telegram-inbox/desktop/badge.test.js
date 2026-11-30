const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const { badgeLabel, createBadgePng } = require("./badge");

test("badgeLabel caps at 99+", () => {
  assert.equal(badgeLabel(0), "1");
  assert.equal(badgeLabel(7), "7");
  assert.equal(badgeLabel(42), "42");
  assert.equal(badgeLabel(99), "99");
  assert.equal(badgeLabel(100), "99+");
});

test("createBadgePng returns a valid RGBA PNG", () => {
  const png = createBadgePng(12);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(png.readUInt32BE(20), 32);
  assert.equal(png[24], 8);
  assert.equal(png[25], 6);

  const idatStart = png.indexOf(Buffer.from("IDAT"));
  const idatLength = png.readUInt32BE(idatStart - 4);
  const raw = zlib.inflateSync(png.subarray(idatStart + 4, idatStart + 4 + idatLength));
  assert.equal(raw.length, (32 * 4 + 1) * 32);
  assert.ok(raw.some((value, index) => index % (32 * 4 + 1) !== 0 && value === 255));
});
