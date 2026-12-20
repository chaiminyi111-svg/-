const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const publicDir = path.join(__dirname, "..", "public");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");

test("每个弹层都有关闭按钮，点遮罩和 Esc 才能统一关掉", () => {
  const modals = [...html.matchAll(/<div id="([A-Za-z]+Modal)" class="modal[^"]*"/g)].map(match => match[1]);
  assert.ok(modals.length >= 10, "弹层数量不对，选择器可能过期了");
  for (const id of modals) {
    const start = html.indexOf(`<div id="${id}"`);
    const end = html.indexOf('class="modal-close"', start);
    const next = html.indexOf('<div id="', start + 10);
    assert.ok(end > -1 && (next === -1 || end < next), `${id} 缺少 .modal-close 按钮`);
  }
});

test("遮罩点击与 Esc 走通用关闭逻辑，不再逐个写死", () => {
  assert.match(app, /event\.target !== modal\) return;\s*\n\s*closeModalElement\(modal\);/);
  assert.match(app, /function topVisibleModal\(\)/);
  assert.match(app, /function closeModalElement\(modal\)/);
});

test("渠道设置按段落折叠，段落结构完整", () => {
  const sections = [...html.matchAll(/<details class="channel-section" data-section="([a-z-]+)"/g)].map(match => match[1]);
  assert.deepEqual(sections, [
    "appearance",
    "customer-page",
    "jump-image",
    "share-card",
    "telegram",
    "whatsapp",
    "translate",
    "ai",
    "autoreply",
  ]);
  for (const id of ["channelsModal", "channelsClose", "telegramForm", "whatsappForm", "translateForm", "aiForm", "autoReplyForm"]) {
    assert.ok(html.includes(`id="${id}"`), `${id} 被改丢了`);
  }
});

test("分组与套餐按段落折叠，字段和按钮都还在", () => {
  assert.match(app, /<details class="group-section" data-section="plan"/);
  for (const section of ["plan", "leader", "accounts", "assignment", "invite"]) {
    assert.match(app, new RegExp(`data-section="${section}"`), `分组缺少 ${section} 段`);
  }
  for (const hook of [
    "data-group-plan-tier",
    "data-group-plan-date",
    'data-group-action="save-plan"',
    'data-group-action="renew-plan"',
    'data-group-action="set-leader"',
    'data-group-action="invite"',
    'data-group-action="save-assignment"',
    "data-group-field=\"maxActive\"",
  ]) {
    assert.ok(app.includes(hook), `分组操作 ${hook} 被改丢了`);
  }
  assert.match(html, /id="groupsExpandAll"/);
  assert.match(html, /id="groupsCollapseAll"/);
});

test("说明弹窗已下线，顶栏不再有「说明」入口", () => {
  assert.ok(!html.includes('id="helpBtn"'), "顶栏「说明」按钮应该已经拿掉");
  assert.ok(!html.includes('id="helpModal"'), "说明弹窗应该一起删掉");
  assert.ok(!/helpModal|openHelpModal|helpBtn/.test(app), "app.js 里还留着说明弹窗的代码");
});

test("快捷回复按人隔离，可以上下调顺序，点一条就插进输入框", () => {
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");
  assert.match(app, /\$\("#cannedBtn"\)\.addEventListener\("click", openCannedModal\)/);
  assert.match(app, /\/api\/canned-replies\/order/);
  // 排序用 ↑↓ 按钮：首尾自动置灰，点按钮换位并整表写回
  assert.match(app, /className = "canned-order-btn"/);
  assert.match(app, /moveCannedReply\(reply, -1\)/);
  assert.match(app, /up\.disabled = replies\.indexOf\(reply\) === 0/);
  assert.match(css, /\.canned-order-btn:disabled/);
  // 整条卡片可点，点了直接插入当前会话的输入框
  assert.match(app, /item\.classList\.add\("canned-item-clickable"\)/);
  assert.match(app, /item\.addEventListener\("click", \(\) => insertCannedReply\(reply\)\)/);
});

test("管理弹窗折叠头只吃纯文字说明，带元素的段落留在正文", () => {
  assert.match(app, /const p = descNode\?\.tagName === "P" && !descNode\.children\.length \? descNode : null;/);
  // 当前 IP 必须独立成段，否则会被折叠头当说明吃掉，安全页每次都报 null
  const ipBlock = html.slice(html.indexOf('id="adminIpAllowlist"'), html.indexOf('id="adminIpSave"'));
  assert.ok(ipBlock.includes('id="adminCurrentIp"'), "当前 IP 应排在白名单输入框之后");
  assert.match(app, /\$\("#adminCurrentIp"\)\.textContent = security\.currentIp/);
});

test("复选框行用统一布局，不会被拉满整行", () => {
  const css = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");
  assert.match(css, /\.checkline,\s*\n\.group-checkline \{/);
  assert.match(css, /\.checkline input\[type="checkbox"\],\s*\n\.group-checkline input \{/);
});

test("顶栏不再有状态下拉、关闭会话和标记未读，只留状态角标", () => {
  assert.ok(!html.includes('id="statusSelect"'), "状态下拉应已移除");
  assert.ok(!html.includes('id="conversationStatusBtn"'), "关闭会话按钮应该已经拿掉");
  assert.ok(!html.includes('id="markUnreadBtn"'), "标记未读按钮应该已经拿掉");
  assert.ok(!/conversationStatusBtn|markUnreadBtn|markConversationUnread/.test(app), "app.js 里还留着这两个按钮的代码");
  assert.ok(html.includes('id="chatStatusState"'), "会话状态角标不见了");
  assert.ok(html.includes('id="chatReadState"'), "已读/未读角标不见了");
  assert.match(app, /function renderConversationStatus\(conversation\)/);
  assert.ok(!/statusSelect/.test(app), "app.js 里还留着 statusSelect");
});

test("附件不限格式，支持拖拽和粘贴文件", () => {
  const input = html.match(/<input id="fileInput"[^>]*>/)[0];
  assert.ok(!input.includes("accept="), "文件选择器不要再限制格式");
  assert.match(app, /function handlePastedFile\(event\)/);
  assert.match(app, /window\.addEventListener\("paste", handlePastedFile, true\)/);
  assert.match(app, /function bindChatFileDrop\(\)/);
  assert.match(app, /void sendDroppedFiles\(files\)/);
});

test("会话列表不再有状态下拉式筛选，关闭的会话直接留在列表里", () => {
  assert.ok(!html.includes('class="status-tabs"'), "状态筛选行应已移除");
  assert.ok(!html.includes('data-status="open"'), "状态筛选按钮应已移除");
  assert.ok(!html.includes('data-duplicates="1"'), "重复筛选入口应已移除");
  assert.match(app, /filters: \{ scope: "all", status: "all", q: "" \}/);
  assert.ok(!/renderDuplicateTab/.test(app), "renderDuplicateTab 应已删除");
  // 列表行仍要标出已关闭，否则关掉的会话混在列表里看不出来
  assert.match(app, /status\.className = "status-chip " \+ conversation\.status/);
});

test("侧栏提供一键派单入口", () => {
  assert.match(html, /<button id="bulkAssignBtn"[^>]*>一键派单/);
  assert.match(html, /id="bulkAssignLoads"/);
  assert.match(app, /function openBulkAssignMenu\(/);
  assert.match(app, /api\("\/api\/conversations\/bulk-assign", \{/);
  assert.match(app, /strategy: "round_robin"/);
  assert.match(app, /strategy: "least_active"/);
});

test("派单设置带在线优先、超时升级和规则编辑", () => {
  assert.match(html, /id="autoAssignOnlineOnly"/);
  assert.match(html, /id="autoAssignEscalate"/);
  assert.match(html, /value="least_backlog"/);
  assert.match(html, /id="dispatchRuleList"/);
  assert.match(html, /id="dispatchRuleAdd"/);
  assert.match(app, /function renderDispatchRules\(/);
  assert.match(app, /function addDispatchRule\(/);
  assert.match(app, /onlineOnly: \$\("#autoAssignOnlineOnly"\)\.checked/);
  assert.match(app, /escalateMinutes: Number\(\$\("#autoAssignEscalate"\)\.value\)/);
});

test("派单入口按后端 canDispatch 判定，客服不再显示派单", () => {
  assert.match(app, /if \(typeof state\.me\?\.canDispatch === "boolean"\) return state\.me\.canDispatch;/);
  assert.match(app, /const canAssignHere = canBulkAssign\(\)/);
  assert.match(app, /const canAssign = canBulkAssign\(\)/);
});

test("发送不再等回执：输入框不会被上一条消息锁住", () => {
  const sendStart = app.indexOf("async function sendMessage(");
  const sendEnd = app.indexOf("function attachmentMessageType", sendStart);
  const sendBody = app.slice(sendStart, sendEnd);
  assert.ok(sendStart > -1 && sendEnd > sendStart, "sendMessage 找不到了");
  assert.doesNotMatch(sendBody, /state\.sending/, "发送时不能再用 state.sending 锁住输入框");
  assert.doesNotMatch(sendBody, /button\.textContent = "发送中/, "按钮不该再变成「发送中…」");
  assert.match(app, /send\.disabled = !configured \|\| Boolean\(lock\) \|\| state\.uploading;/);

  const uploadStart = app.indexOf("async function uploadAttachment");
  const uploadBody = app.slice(uploadStart, app.indexOf("function attachmentMessageType", uploadStart));
  assert.doesNotMatch(uploadBody, /state\.sending/, "附件上传也不该被文本发送挡住");
});

test("会话列表可以按日分组：今日 / 昨日 / 更早，且组长能自己开关", () => {
  assert.match(html, /id="dayGroupBtn"/, "侧栏要有「按日分组」开关");
  assert.match(app, /const DAY_SECTIONS = \[/);
  for (const name of ["今日", "昨日", "更早"]) {
    assert.ok(app.includes(`name: "${name}"`), `缺少「${name}」分组`);
  }
  assert.match(app, /function toggleDaySection\(/);
  assert.match(app, /localStorage\.setItem\(DAY_GROUP_KEY/, "开关要记住组长的选择");
  assert.match(app, /function conversationDay\(conversation\) \{\n  const stamp = conversationSortStamp\(conversation\);/, "分天也按会话排序时间戳");
  assert.match(app, /return conversation\.lastInboundAt\n    \|\| conversation\.lastMessageAt/, "客户最后一条消息优先，客服回复不挪位置");
});

test("超管可以聊天，会话按管理员折叠，组长照旧只能回自己的", () => {
  // 超管兜底插话：前后端都放行
  const server = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.match(app, /if \(isSuperAdminUser\(\)\) return "";/);
  assert.match(server, /if \(isSuperAdmin\(user\)\) return null;/);
  // 超管按管理员（分组组长）归段，标题就是管理员名字
  assert.match(app, /key: `leader-\$\{leaderId\}`/);
  assert.match(app, /conversation\.groupLeaderName \|\| conversation\.groupLeaderUsername/);
  // 超管列表顶部先放「未读」段，再按管理员分段
  assert.match(app, /if \(isSuperAdminUser\(\)\) \{\n    const nodes = \[\.\.\.unreadNodes\];/);
  // 超管列表不再按天分组，开关也藏起来
  assert.match(app, /dayGroupBtn\.hidden = isSuperAdminUser\(\)/);
});

test("「进人」按客户去重，用当日重置后的线索数而不是会话数", () => {
  assert.match(app, /function renderIncomingStat\(\)/);
  assert.match(app, /leads\.valid/, "进人取有效线索（首次出现）");
  assert.ok(!/sidebarIncoming"\)\.textContent = Number\(summary\.newConversations/.test(app),
    "进人不能再直接取会话数");
});

test("统计员只能看大屏，Esc 也退不出去", () => {
  const screen = fs.readFileSync(path.join(publicDir, "screen.js"), "utf8");
  assert.match(screen, /viewer-only/);
  assert.match(screen, /if \(document\.body\.classList\.contains\("viewer-only"\)\) return;/);
});

test("大屏显示真正的重置时间，而不是写死 12:00", () => {
  const screen = fs.readFileSync(path.join(publicDir, "screen.js"), "utf8");
  const server = fs.readFileSync(path.join(__dirname, "..", "src", "app.js"), "utf8");
  assert.match(screen, /function screenResetLabel/);
  assert.match(screen, /已重置/);
  assert.match(server, /const reset = statsResetInfo\(req\.user\);/, "大屏接口要取最近一次重置");
  assert.match(server, /^\s+reset,$/m, "重置信息要放进大屏响应");
});

test("侧栏筛选默认收起，会话列表紧贴「收件箱」标题", () => {
  const start = html.indexOf('<div id="sidebarFilters"');
  assert.ok(start > -1, "缺少 #sidebarFilters 折叠容器");
  assert.match(html.slice(start, start + 80), /hidden/, "筛选面板默认应该收起");
  const end = html.indexOf('<div id="conversationList"', start);
  assert.ok(end > start, "会话列表应该在筛选面板后面");
  const panel = html.slice(start, end);
  for (const id of ["searchInput", "countMine", "filterUnread", "sidebarStatsDetails"]) {
    assert.ok(panel.includes(`id="${id}"`), `${id} 应该在折叠面板里，否则收起后列表不会上移`);
  }
  // 「勾选删除」以前藏在折叠面板里，超管不点「筛选」根本看不到，现在挪到面板外
  assert.match(html, /<\/div>\s*<div id="bulkBar"/, "勾选按钮要在筛选面板外，不然超管找不到");
  assert.match(html, /<\/div>\s*<div id="bulkSelectFooter"/, "勾选底部条要留在面板外，否则勾选时看不到");
  assert.ok(html.includes('id="sidebarFiltersBtn"'), "缺少「筛选」开关");
  assert.match(app, /function applySidebarFilters\(\)/);
  assert.match(app, /toggleSidebarFilters\(false\);\n  renderConversationList\(\);/, "选完快捷筛选应该自动收起");
});

test("提示音：顶栏有铃铛开关，首次点击会解锁自动播放", () => {
  assert.ok(html.includes('id="soundBtn"'), "顶栏缺少提示音开关");
  assert.match(app, /function unlockNotificationAudio\(\)/);
  assert.match(app, /document\.addEventListener\(gesture, unlockNotificationAudio/, "第一次点击要解锁音频");
  assert.match(app, /if \(error\?\.name !== "NotAllowedError" \|\| audioBlockedNotified\) return;/, "被浏览器拦了要提示，不能静默吞掉");
  assert.match(app, /setNotificationSound\(off \? lastAudibleSoundId\(\) : "off"\)/, "铃铛要能在静音和上次铃声之间切换");
});

test("一键清理会话：超管按钮放在侧栏标题行，不用展开筛选也能点", () => {
  const start = html.indexOf('<div id="sidebarFilters"');
  const end = html.indexOf('<div id="bulkSelectFooter"', start);
  const panel = html.slice(start, end);
  assert.ok(!panel.includes('id="cleanOldBtn"'), "清理按钮不能藏在折叠的筛选面板里");
  const header = html.slice(html.indexOf('<div class="sidebar-top-actions">'), start);
  assert.ok(header.includes('id="cleanOldBtn"'), "清理按钮应该在侧栏标题行");
  assert.match(header, /id="cleanOldBtn"[^>]*hidden/, "默认隐藏，等角色确定再显示");
  assert.match(app, /cleanOldBtn\.hidden = !superAdmin/, "只有超管能看到");
  assert.match(app, /if \(!isSuperAdminUser\(\)\) \{\n    showToast\("只有超级管理员可以删除会话", "error"\);/, "非超管点了也要拦住");
});

test("同事正在回复：列表闪 + 聊天顶部闪，自己打字不闪自己", () => {
  assert.ok(html.includes('id="typingBanner"'), "聊天区要有闪烁提示条");
  assert.match(html, /id="typingBanner"[^>]*role="status"/, "提示条要能被读屏软件播报");
  assert.match(app, /typingChip\.dataset\.typingChip = ""/, "列表行里要有「正在回复」标记");
  assert.match(app, /if \(userId === Number\(state\.me\?\.id\)\) return;/, "自己打字不该闪自己");
  assert.match(app, /api\(`\/api\/conversations\/\$\{conversationId\}\/typing`, \{ method: "POST", body: \{ typing: true \} \}\)/, "有字就上报正在回复");
  assert.match(app, /stopTyping\(conversationId\);\n/, "发出去之后要立刻撤掉");
  assert.match(app, /input\.addEventListener\("input", [\s\S]{0,320}?if \(input\.value\.trim\(\)\) pingTyping\(\);\n    else stopTyping\(\);/, "清空输入框要撤掉");
  assert.match(css, /@keyframes typingBlink/, "要有闪烁动画");
  assert.match(css, /\.typing-chip \{[\s\S]*?animation: typingBlink/, "列表标记要闪");
  assert.match(css, /\.typing-banner \{[\s\S]*?animation: typingBlink/, "顶部提示条要闪");
  assert.match(css, /prefers-reduced-motion[\s\S]{0,120}typing-banner/, "关掉动效的人不该被闪");
});
