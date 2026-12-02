const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");

const { dayKey, rangeStart, sqlDay } = require("../src/day");

test("stats day rolls over at 12:00 Asia/Shanghai", () => {
  assert.equal(dayKey(new Date("2026-12-02T03:59:00.000Z"), 12), "2026-12-01");
  assert.equal(dayKey(new Date("2026-12-02T04:00:00.000Z"), 12), "2026-12-02");
  assert.equal(dayKey(new Date("2026-12-02T15:59:00.000Z"), 12), "2026-12-02");
  assert.equal(dayKey(new Date("2026-12-02T16:00:00.000Z"), 12), "2026-12-02");
  assert.equal(dayKey(new Date("2026-12-03T03:59:00.000Z"), 12), "2026-12-02");
});

test("range start is the noon boundary of the first stats day", () => {
  const now = new Date("2026-12-02T05:30:00.000Z");
  assert.equal(rangeStart(1, now, 12).toISOString(), "2026-12-02T04:00:00.000Z");
  assert.equal(rangeStart(7, now, 12).toISOString(), "2026-11-26T04:00:00.000Z");
  assert.equal(
    rangeStart(1, new Date("2026-12-02T03:30:00.000Z"), 12).toISOString(),
    "2026-12-01T04:00:00.000Z"
  );
});

test("day start hour stays configurable", () => {
  assert.equal(dayKey(new Date("2026-12-02T03:59:00.000Z"), 0), "2026-12-02");
  assert.equal(rangeStart(1, new Date("2026-12-02T03:59:00.000Z"), 0).toISOString(), "2026-12-01T16:00:00.000Z");
  assert.equal(sqlDay("created_at", 12), "substr(datetime(created_at, '-240 minutes'), 1, 10)");
  assert.equal(sqlDay("created_at", 0), "substr(datetime(created_at, '+480 minutes'), 1, 10)");
});

test("sql day buckets agree with dayKey", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t (created_at TEXT)");
  const samples = [
    "2026-12-02T03:59:00.000Z",
    "2026-12-02T04:00:00.000Z",
    "2026-12-02T16:00:00.000Z",
    "2026-12-01T20:00:00.000Z"
  ];
  const insert = db.prepare("INSERT INTO t (created_at) VALUES (?)");
  for (const value of samples) insert.run(value);
  const rows = db.prepare(`SELECT created_at, ${sqlDay("created_at", 12)} AS day FROM t ORDER BY created_at`).all();
  for (const row of rows) {
    assert.equal(row.day, dayKey(new Date(row.created_at), 12));
  }
  db.close();
});
