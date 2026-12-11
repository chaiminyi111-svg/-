const test = require("node:test");
const assert = require("node:assert/strict");

const { createWatchdog } = require("../src/watchdog");

function fakeLogger() {
  const lines = [];
  const push = level => (...args) => lines.push(`${level} ${args.join(" ")}`);
  return { lines, info: push("info"), warn: push("warn"), error: push("error") };
}

function fakeFetch() {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, status: 200 };
  };
  impl.calls = calls;
  return impl;
}

test("掉线的号会被自动拉起，连续 3 次失败后发告警", async () => {
  const logger = fakeLogger();
  const fetchImpl = fakeFetch();
  const accounts = {
    enabled: true,
    reviveStalled: async () => ({ revived: [{ id: 16, label: "Telegram · @Vic9458", error: "" }], stuck: [] })
  };
  const watchdog = createWatchdog({
    config: { telegramToken: "bot-token", opsChatId: "-100123" },
    logger,
    accounts,
    fetchImpl
  });

  await watchdog.tick();
  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 0, "前两次只重连，不该告警");

  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 1, "第三次仍未恢复才告警");
  assert.match(fetchImpl.calls[0].body.text, /连续 3 次自动重连/);
  assert.equal(fetchImpl.calls[0].body.chat_id, "-100123");

  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 1, "告警后一小时内不重复轰炸");
});

test("凭据作废这类问题不重连，直接告警人工处理", async () => {
  const logger = fakeLogger();
  const fetchImpl = fakeFetch();
  const accounts = {
    enabled: true,
    reviveStalled: async () => ({
      revived: [],
      stuck: [{ id: 16, label: "Telegram · @Vic9458", error: "AUTH_KEY_UNREGISTERED" }]
    })
  };
  const watchdog = createWatchdog({
    config: { telegramToken: "bot-token", opsChatId: "-100123" },
    logger,
    accounts,
    fetchImpl
  });

  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].body.text, /需要人工处理/);

  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 1, "同一问题不重复告警");
});

test("账号恢复后计数清零，下次掉线重新从 1 数起", async () => {
  const logger = fakeLogger();
  const fetchImpl = fakeFetch();
  let mode = "down";
  const accounts = {
    enabled: true,
    reviveStalled: async () => (mode === "down"
      ? { revived: [{ id: 16, label: "Telegram · @Vic9458", error: "" }], stuck: [] }
      : { revived: [], stuck: [] })
  };
  const watchdog = createWatchdog({
    config: { telegramToken: "bot-token", opsChatId: "-100123" },
    logger,
    accounts,
    fetchImpl
  });

  await watchdog.tick();
  await watchdog.tick();
  mode = "up";
  await watchdog.tick();
  mode = "down";
  await watchdog.tick();
  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 0, "恢复后重新计数，不该累积到 3 次");
});

test("没配 Bot 时只记日志，不抛错", async () => {
  const logger = fakeLogger();
  const fetchImpl = fakeFetch();
  const accounts = {
    enabled: true,
    reviveStalled: async () => ({ revived: [], stuck: [{ id: 16, label: "TG", error: "2FA is enabled" }] })
  };
  const watchdog = createWatchdog({ config: {}, logger, accounts, fetchImpl });

  await watchdog.tick();
  assert.equal(fetchImpl.calls.length, 0);
  assert.ok(logger.lines.some(line => line.includes("看门狗告警")));
});
