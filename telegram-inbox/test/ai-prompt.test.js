const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase } = require("../src/db");
const { createAIService, mergeSystemMessages } = require("../src/ai");
const { createLogger } = require("../src/util");

test("mergeSystemMessages：系统提示并进第一条用户消息", () => {
  const merged = mergeSystemMessages([
    { role: "system", content: "你是客服" },
    { role: "user", content: "客户：多少钱？" },
    { role: "assistant", content: "稍等" }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].role, "user");
  assert.equal(merged[0].content, "你是客服\n\n客户：多少钱？");
  assert.equal(merged[1].role, "assistant");

  // 没有 system 时原样返回
  const plain = [{ role: "user", content: "hi" }];
  assert.deepEqual(mergeSystemMessages(plain), plain);

  // 只有 system 时兜底成一条 user
  assert.deepEqual(
    mergeSystemMessages([{ role: "system", content: "规则" }]),
    [{ role: "user", content: "规则" }]
  );
});

test("免费公共接口不发送 system 角色，请求体里只有 user", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-ai-prompt-"));
  const db = openDatabase(path.join(tempDir, "test.db"));
  t.after(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push({ url: String(url), body: JSON.parse(options.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: "您好，100 美金" } }] })
    };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const ai = createAIService({
    db,
    config: {
      aiBaseUrl: "https://text.pollinations.ai/openai",
      aiModel: "openai",
      maxMessageLength: 4096
    },
    logger: createLogger("error"),
    broadcaster: { broadcast() {} },
    sendReply: async () => ({})
  });

  assert.equal(ai.configured(), true);
  const reply = await ai.testConnection();
  assert.equal(reply.ok, true);
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].body.messages.some(item => item.role === "system"), "免费接口不能带 system");
  assert.equal(sent[0].body.messages[0].role, "user");
  assert.match(sent[0].body.messages[0].content, /连接测试/);
});
