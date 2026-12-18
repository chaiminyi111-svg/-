const assert = require("node:assert/strict");
const test = require("node:test");

const { withRetry } = require("../src/telegram");

function networkError(message = "无法连接 Telegram API") {
  return Object.assign(new Error(message), { code: "NETWORK_ERROR" });
}

test("withRetry 重试瞬时网络错误后成功", async () => {
  let calls = 0;
  const result = await withRetry(async () => {
    calls += 1;
    if (calls < 3) throw networkError();
    return "ok";
  }, { baseDelayMs: 1 });

  assert.equal(result, "ok");
  assert.equal(calls, 3);
});

test("withRetry 用尽次数后抛出最后一次错误", async () => {
  let calls = 0;
  await assert.rejects(
    () => withRetry(async () => {
      calls += 1;
      throw networkError("下载 Telegram 文件失败");
    }, { attempts: 3, baseDelayMs: 1 }),
    /下载 Telegram 文件失败/
  );
  assert.equal(calls, 3);
});

test("withRetry 不重试业务错误（例如文件过大）", async () => {
  let calls = 0;
  await assert.rejects(
    () => withRetry(async () => {
      calls += 1;
      throw Object.assign(new Error("file is too big"), { code: "API_ERROR" });
    }, { baseDelayMs: 1 }),
    /file is too big/
  );
  assert.equal(calls, 1);
});
