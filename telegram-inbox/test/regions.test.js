const test = require("node:test");
const assert = require("node:assert/strict");
const { REGIONS, regionByTz, isRegionTz } = require("../src/regions");
const { toConversationSummary } = require("../src/util");

test("地区表：拉美和主要国家都在，时区能被 Intl 认出来", () => {
  assert.ok(REGIONS.length > 60, "国家/地区数量不对");
  for (const name of ["秘鲁", "阿根廷", "智利", "哥伦比亚", "墨西哥", "委内瑞拉", "西班牙", "巴西", "泰国"]) {
    const hit = REGIONS.find(item => item.country === name);
    assert.ok(hit, `缺${name}`);
    assert.doesNotThrow(
      () => new Intl.DateTimeFormat("zh-CN", { timeZone: hit.tz }).format(new Date()),
      `${name} 的时区 ${hit.tz} 不合法`
    );
  }
  assert.deepEqual(regionByTz("America/Lima"), { country: "秘鲁", tz: "America/Lima" });
  assert.equal(regionByTz(""), null);
  assert.equal(regionByTz(undefined), null);
  assert.equal(isRegionTz("America/Lima"), true);
  assert.equal(isRegionTz("Mars/Olympus"), false);
});

test("会话摘要：账号设了地区就带上国家，没设就是 null", () => {
  const withRegion = toConversationSummary({ id: 1, status: "open", account_label: "秘鲁线", account_default_region: "America/Lima" });
  assert.deepEqual(withRegion.accountRegion, { country: "秘鲁", tz: "America/Lima" });

  const without = toConversationSummary({ id: 2, status: "open", account_label: "随便" });
  assert.equal(without.accountRegion, null);
});
