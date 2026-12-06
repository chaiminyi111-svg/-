// 工单面板。依赖 app.js 的全局：$ / $$ / api / state / escapeHtml / formatDateTime /
// isAdminUser / isSuperAdminUser / showToast，所以必须排在 app.js 之后加载。
const TICKET_STATUS_LABELS = {
  new: "待处理", in_progress: "处理中", waiting_customer: "等客户", resolved: "已解决", closed: "已关闭"
};
const TICKET_STATUS_CHOICES = [
  ["all", "全部"], ["new", "待处理"], ["in_progress", "处理中"],
  ["waiting_customer", "等客户"], ["resolved", "已解决"], ["closed", "已关闭"]
];
const TICKET_PRIORITY_LABELS = { p0: "P0 紧急", p1: "P1 高", p2: "P2 普通", p3: "P3 低" };
const TICKET_PRIORITY_CHOICES = [
  ["all", "全部"], ["p01", "P0+P1"], ["p0", "P0"], ["p1", "P1"], ["p2", "P2"], ["p3", "P3"]
];
const TICKET_CATEGORY_LABELS = {
  general: "通用", consult: "咨询", bug: "故障", billing: "账务", complaint: "投诉", feature: "需求"
};
const TICKET_EVENT_LABELS = {
  created: "创建", status: "状态", priority: "优先级", assignee: "负责人", claimed: "领取",
  note: "内部备注", reply: "回复客户", escalated: "SLA 升级", auto_assigned: "自动派单",
  title: "标题", description: "描述", category: "分类", tags: "标签"
};
const TICKET_EVENT_ICONS = {
  created: "＋", status: "⇄", priority: "!", assignee: "→", claimed: "✓", note: "✎",
  reply: "↩", escalated: "⤴", auto_assigned: "⚙", title: "✎", description: "✎", category: "◈", tags: "◇"
};

const ticketState = {
  view: "mine",
  status: "all",
  priority: "all",
  q: "",
  items: [],
  counts: {},
  assignees: [],
  activeId: null,
  detail: null,
  mode: "empty",
  selected: new Set(),
  commentMode: "internal",
  loading: false
};

function ticketStatusLabel(status) {
  return TICKET_STATUS_LABELS[status] || status;
}

function ticketPriorityLabel(priority) {
  return TICKET_PRIORITY_LABELS[priority] || priority;
}

function ticketUserName(id) {
  if (!id) return "未指派";
  const known = [...ticketState.assignees, ...(state.users || [])];
  const user = known.find(item => Number(item.id) === Number(id));
  return user ? (user.displayName || user.username) : `#${id}`;
}

function ticketEventText(event) {
  const label = TICKET_EVENT_LABELS[event.type] || event.type;
  if (event.type === "status") {
    return `状态：${ticketStatusLabel(event.fromValue)} → ${ticketStatusLabel(event.toValue)}`;
  }
  if (event.type === "priority") {
    return `优先级：${ticketPriorityLabel(event.fromValue)} → ${ticketPriorityLabel(event.toValue)}`;
  }
  if (["assignee", "claimed", "escalated", "auto_assigned"].includes(event.type)) {
    const from = event.fromValue ? ticketUserName(event.fromValue) : "未指派";
    return `${label}：${from} → ${ticketUserName(event.toValue)}`;
  }
  if (event.type === "note" || event.type === "reply") return event.body || label;
  return event.body ? `${label}：${event.body}` : label;
}

function ticketSlaText(ticket) {
  if (ticket.status === "resolved" || ticket.status === "closed") return "已结束";
  const due = ticket.resolutionDueAt || ticket.firstResponseDueAt;
  if (!due) return "无 SLA";
  const minutes = Math.round((new Date(due) - Date.now()) / 60000);
  if (minutes <= 0) {
    const over = Math.abs(minutes);
    return over >= 60 ? `已超时 ${Math.round(over / 60)} 小时` : `已超时 ${over} 分钟`;
  }
  if (minutes >= 60) return `还剩 ${Math.round(minutes / 60)} 小时`;
  return `还剩 ${minutes} 分钟`;
}

function ticketSlaClass(ticket) {
  if (ticket.status === "resolved" || ticket.status === "closed") return "";
  const due = ticket.resolutionDueAt || ticket.firstResponseDueAt;
  if (!due) return "";
  const minutes = (new Date(due) - Date.now()) / 60000;
  if (minutes <= 0) return " over";
  if (minutes <= 60) return " warn";
  return "";
}

function openTickets(ticketId = null) {
  $("#ticketModal").hidden = false;
  $("#ticketScopeLine").textContent = isSuperAdminUser()
    ? "全部工单：按分组归档，超管可以看所有组。"
    : isAdminUser()
      ? "本组工单：组里谁在处理、有没有超时。"
      : "本组工单：你负责的和还没人认领的。";
  ticketState.selected.clear();
  Promise.all([loadTicketAssignees(), loadTickets(), loadTicketStats()]).then(() => {
    if (ticketId) openTicket(ticketId);
  });
}

function closeTickets() {
  $("#ticketModal").hidden = true;
  $("#ticketModal").classList.remove("ticket-detail-active");
  ticketState.activeId = null;
  ticketState.detail = null;
  ticketState.mode = "empty";
  ticketState.selected.clear();
}

function ticketQuery() {
  const params = new URLSearchParams({
    view: ticketState.view,
    status: ticketState.status,
    priority: ticketState.priority
  });
  if (ticketState.q.trim()) params.set("q", ticketState.q.trim());
  return params.toString();
}

async function loadTickets() {
  if (ticketState.loading) return;
  ticketState.loading = true;
  try {
    const data = await api(`/api/tickets?${ticketQuery()}`);
    ticketState.items = data.items || [];
    ticketState.counts = data.counts || {};
    for (const id of [...ticketState.selected]) {
      if (!ticketState.items.some(ticket => ticket.id === id)) ticketState.selected.delete(id);
    }
    renderTicketRail();
    renderTicketList();
    renderTicketBulk();
    updateTicketBadge();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    ticketState.loading = false;
  }
}

async function loadTicketAssignees() {
  try {
    const data = await api("/api/tickets/assignees");
    ticketState.assignees = data.assignees || [];
  } catch {
    ticketState.assignees = [];
  }
}

async function loadTicketStats() {
  try {
    const data = await api("/api/tickets/stats");
    renderTicketSlaSummary(data.stats || null);
  } catch {
    renderTicketSlaSummary(null);
  }
}

function updateTicketBadge() {
  const badge = $("#ticketBadge");
  if (!badge) return;
  const open = Number(ticketState.counts.open || 0);
  badge.hidden = !open;
  badge.textContent = open > 99 ? "99+" : String(open);
}

function renderTicketRail() {
  $$(".tickets-rail .ticket-view").forEach(button => {
    const badge = button.querySelector("[data-count]");
    if (badge) badge.textContent = String(ticketState.counts[button.dataset.view] ?? 0);
    button.classList.toggle("active", button.dataset.view === ticketState.view);
  });
}

function renderTicketFilters() {
  const statusWrap = $("#ticketStatusChips");
  const priorityWrap = $("#ticketPriorityChips");
  statusWrap.replaceChildren();
  priorityWrap.replaceChildren();

  for (const [value, label] of TICKET_STATUS_CHOICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-chip" + (ticketState.status === value ? " active" : "");
    button.dataset.ticketStatus = value;
    button.textContent = label;
    statusWrap.appendChild(button);
  }
  for (const [value, label] of TICKET_PRIORITY_CHOICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-chip" + (ticketState.priority === value ? " active" : "");
    button.dataset.ticketPriority = value;
    button.textContent = label;
    priorityWrap.appendChild(button);
  }
}

function renderTicketSlaSummary(stats) {
  const box = $("#ticketSlaSummary");
  if (!stats) {
    box.hidden = true;
    return;
  }
  const open = Number(stats.counts?.open || 0);
  const overdue = Number(stats.counts?.overdue || 0);
  const resolvedToday = Number(stats.resolvedToday || 0);
  const onTime = open > 0 ? Math.round(((open - overdue) / open) * 100) : 100;
  box.hidden = false;
  box.replaceChildren();

  const strong = document.createElement("strong");
  strong.textContent = overdue ? `${overdue} 张超时` : "没有超时工单";
  const line = document.createElement("span");
  line.textContent = `今日解决 ${resolvedToday} 张 · 在办 ${open} 张`;
  const bar = document.createElement("div");
  bar.className = "ticket-sla-bar";
  const fill = document.createElement("i");
  fill.style.width = `${Math.max(0, Math.min(100, onTime))}%`;
  bar.appendChild(fill);
  const hint = document.createElement("small");
  hint.textContent = `按时率 ${onTime}%${stats.avgFirstResponseMinutes ? ` · 平均首响 ${stats.avgFirstResponseMinutes} 分钟` : ""}`;
  box.append(strong, line, bar, hint);
}

function renderTicketList() {
  const container = $("#ticketItems");
  container.replaceChildren();
  const items = ticketState.items;
  $("#ticketListMeta").textContent = items.length
    ? `${items.length} 张工单${ticketState.view === "mine" ? "（我负责的）" : ""}`
    : "这个范围里没有工单";

  for (const ticket of items) {
    const item = document.createElement("div");
    item.className = "ticket-item"
      + (ticket.id === ticketState.activeId ? " active" : "")
      + (isAdminUser() ? " ticket-selectable" : "");
    item.dataset.ticketId = String(ticket.id);

    if (isAdminUser()) {
      const check = document.createElement("span");
      check.className = "ticket-check" + (ticketState.selected.has(ticket.id) ? " checked" : "");
      check.dataset.ticketCheck = String(ticket.id);
      item.appendChild(check);
    }

    const top = document.createElement("div");
    top.className = "ticket-item-top";
    const no = document.createElement("span");
    no.className = "ticket-item-no";
    no.textContent = ticket.ticketNo;
    const status = document.createElement("span");
    status.className = `ticket-pill ticket-status-${ticket.status}`;
    status.textContent = ticketStatusLabel(ticket.status);
    const priority = document.createElement("span");
    priority.className = `ticket-pill ticket-priority-${ticket.priority}`;
    priority.textContent = ticketPriorityLabel(ticket.priority).split(" ")[0];
    top.append(no, status, priority);
    item.appendChild(top);

    const title = document.createElement("div");
    title.className = "ticket-item-title";
    title.textContent = ticket.title;
    item.appendChild(title);

    const sub = document.createElement("div");
    sub.className = "ticket-item-sub";
    sub.textContent = [ticket.requesterName || "客户", ticket.groupName, ticket.conversationTitle]
      .filter(Boolean).join(" · ");
    item.appendChild(sub);

    const foot = document.createElement("div");
    foot.className = "ticket-item-foot";
    const sla = document.createElement("span");
    sla.className = "ticket-sla" + ticketSlaClass(ticket);
    sla.textContent = ticketSlaText(ticket);
    foot.appendChild(sla);
    const assignee = document.createElement("span");
    assignee.className = ticket.assigneeId ? "ticket-item-assignee" : "ticket-unassigned";
    assignee.textContent = ticket.assigneeName || "未指派";
    foot.appendChild(assignee);
    item.appendChild(foot);

    container.appendChild(item);
  }
}

function renderTicketBulk() {
  const admin = isAdminUser();
  $("#ticketSelectAllWrap").hidden = !admin;
  const bar = $("#ticketBulkBar");
  const count = ticketState.selected.size;
  bar.hidden = !admin || count === 0;
  if (!count) {
    $("#ticketSelectAll").checked = false;
    return;
  }
  $("#ticketBulkCount").textContent = `已选 ${count} 张`;
  const select = $("#ticketBulkAssignee");
  const current = select.value;
  select.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.textContent = "未指派";
  select.appendChild(none);
  for (const user of ticketState.assignees) {
    const option = document.createElement("option");
    option.value = String(user.id);
    option.textContent = user.displayName;
    select.appendChild(option);
  }
  select.value = current;
  const allChecked = ticketState.items.length > 0
    && ticketState.items.every(ticket => ticketState.selected.has(ticket.id));
  $("#ticketSelectAll").checked = allChecked;
}

async function openTicket(id) {
  try {
    const data = await api(`/api/tickets/${id}`);
    ticketState.activeId = Number(id);
    ticketState.detail = data;
    ticketState.mode = "ticket";
    ticketState.commentMode = "internal";
    renderTicketDetail();
    renderTicketList();
    $("#ticketModal").classList.add("ticket-detail-active");
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderTicketDetail() {
  const pane = $("#ticketDetailPane");
  pane.replaceChildren();
  if (ticketState.mode === "create") return renderTicketCreate();

  const detail = ticketState.detail;
  if (!detail?.ticket) {
    const empty = document.createElement("div");
    empty.className = "ticket-empty";
    const strong = document.createElement("strong");
    strong.textContent = "选一张工单";
    const hint = document.createElement("span");
    hint.textContent = "左边点一张工单看详情，或者点右上角「新建工单」。";
    empty.append(strong, hint);
    pane.appendChild(empty);
    return;
  }

  const ticket = detail.ticket;
  const canManage = isAdminUser();

  const wrap = document.createElement("div");
  wrap.className = "ticket-detail-wrap";

  const head = document.createElement("div");
  head.className = "ticket-detail-head";

  const crumb = document.createElement("div");
  crumb.className = "ticket-detail-crumb";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "ticket-mobile-back";
  back.dataset.ticketAction = "back";
  back.textContent = "← 返回列表";
  crumb.appendChild(back);
  const crumbText = document.createElement("span");
  crumbText.textContent = [ticket.ticketNo, ticket.groupName || "平台工单", ticket.conversationTitle]
    .filter(Boolean).join(" · ");
  crumb.appendChild(crumbText);

  const titleRow = document.createElement("div");
  titleRow.className = "ticket-detail-title-row";
  const title = document.createElement("h3");
  title.className = "ticket-detail-title";
  title.textContent = ticket.title;
  const actions = document.createElement("div");
  actions.className = "ticket-detail-actions";

  if (!ticket.assigneeId) {
    const claim = document.createElement("button");
    claim.type = "button";
    claim.className = "ghost";
    claim.dataset.ticketAction = "claim";
    claim.textContent = "认领";
    actions.appendChild(claim);
  }
  if (canManage) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "ghost danger";
    remove.dataset.ticketAction = "delete";
    remove.textContent = "删除";
    actions.appendChild(remove);
  }
  titleRow.append(title, actions);

  const badges = document.createElement("div");
  badges.className = "ticket-detail-badges";
  badges.innerHTML = [
    `<span class="ticket-pill ticket-status-${escapeHtml(ticket.status)}">${escapeHtml(ticketStatusLabel(ticket.status))}</span>`,
    `<span class="ticket-pill ticket-priority-${escapeHtml(ticket.priority)}">${escapeHtml(ticketPriorityLabel(ticket.priority))}</span>`,
    `<span class="ticket-pill">${escapeHtml(TICKET_CATEGORY_LABELS[ticket.category] || ticket.category)}</span>`,
    `<span class="ticket-sla${ticketSlaClass(ticket)}">${escapeHtml(ticketSlaText(ticket))}</span>`
  ].join("");

  head.append(crumb, titleRow, badges);

  const body = document.createElement("div");
  body.className = "ticket-detail-body";

  const thread = document.createElement("div");
  thread.className = "ticket-thread";

  const descLabel = document.createElement("p");
  descLabel.className = "ticket-section-label";
  descLabel.textContent = "问题描述";
  const desc = document.createElement("div");
  desc.className = "ticket-description";
  desc.textContent = ticket.description || "（没有填写描述）";
  thread.append(descLabel, desc);

  const timelineLabel = document.createElement("p");
  timelineLabel.className = "ticket-section-label";
  timelineLabel.textContent = "处理记录";
  const timeline = document.createElement("div");
  timeline.className = "ticket-timeline";
  for (const event of detail.events || []) {
    timeline.appendChild(renderTicketEvent(event));
  }
  thread.append(timelineLabel, timeline);

  thread.appendChild(renderTicketComposer(ticket));

  const side = document.createElement("aside");
  side.className = "ticket-side";

  const propBlock = document.createElement("div");
  propBlock.className = "ticket-side-block";
  const propTitle = document.createElement("h4");
  propTitle.textContent = "属性";
  propBlock.appendChild(propTitle);
  propBlock.appendChild(ticketPropSelect(
    "状态", "ticketDetailStatus", TICKET_STATUS_LABELS, ticket.status
  ));
  propBlock.appendChild(ticketPropSelect(
    "优先级", "ticketDetailPriority", TICKET_PRIORITY_LABELS, ticket.priority
  ));
  if (canManage) {
    const options = { "": "未指派" };
    for (const user of ticketState.assignees) {
      options[String(user.id)] = `${user.displayName}${user.role === "admin" ? "（组长）" : ""}`;
    }
    if (ticket.assigneeId && !ticketState.assignees.some(user => user.id === ticket.assigneeId)) {
      options[String(ticket.assigneeId)] = ticket.assigneeName || "已停用客服";
    }
    propBlock.appendChild(ticketPropSelect(
      "负责人", "ticketDetailAssignee", options, ticket.assigneeId ? String(ticket.assigneeId) : ""
    ));
  } else {
    propBlock.appendChild(ticketPropText("负责人", ticket.assigneeName || "未指派"));
  }
  propBlock.appendChild(ticketPropText("分组", ticket.groupName || "平台（无分组）"));
  propBlock.appendChild(ticketPropText("创建人", ticket.createdByName || "—"));
  side.appendChild(propBlock);

  const customerBlock = document.createElement("div");
  customerBlock.className = "ticket-side-block";
  const customerTitle = document.createElement("h4");
  customerTitle.textContent = "客户";
  const customerCard = document.createElement("div");
  customerCard.className = "ticket-customer-card";
  const customerTop = document.createElement("div");
  customerTop.className = "ticket-customer-top";
  const avatar = document.createElement("div");
  avatar.className = "ticket-customer-avatar";
  avatar.textContent = (ticket.requesterName || "客").slice(0, 1);
  const customerInfo = document.createElement("div");
  const customerName = document.createElement("strong");
  customerName.textContent = ticket.requesterName || "客户";
  const customerMeta = document.createElement("span");
  customerMeta.textContent = ticket.accountLabel
    ? `${ticket.accountLabel}${ticket.accountChannel ? ` · ${ticket.accountChannel}` : ""}`
    : ticket.conversationChannel || "—";
  customerInfo.append(customerName, customerMeta);
  customerTop.append(avatar, customerInfo);
  customerCard.appendChild(customerTop);
  customerBlock.append(customerTitle, customerCard);
  side.appendChild(customerBlock);

  if (ticket.conversationId) {
    const convBlock = document.createElement("div");
    convBlock.className = "ticket-side-block";
    const convTitle = document.createElement("h4");
    convTitle.textContent = "来源会话";
    const card = document.createElement("div");
    card.className = "ticket-link-card";
    const convName = document.createElement("strong");
    convName.textContent = ticket.conversationTitle || `会话 #${ticket.conversationId}`;
    const convHint = document.createElement("span");
    convHint.textContent = "回复客户会发到这个会话里。";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.dataset.ticketAction = "open-conversation";
    openBtn.textContent = "打开会话";
    card.append(convName, convHint, openBtn);
    convBlock.append(convTitle, card);
    side.appendChild(convBlock);
  }

  const slaBlock = document.createElement("div");
  slaBlock.className = "ticket-side-block";
  const slaTitle = document.createElement("h4");
  slaTitle.textContent = "SLA";
  slaBlock.appendChild(slaTitle);
  slaBlock.appendChild(ticketPropText(
    "首响截止", ticket.firstResponseDueAt ? formatDateTime(ticket.firstResponseDueAt) : "—"
  ));
  slaBlock.appendChild(ticketPropText(
    "解决截止", ticket.resolutionDueAt ? formatDateTime(ticket.resolutionDueAt) : "—"
  ));
  slaBlock.appendChild(ticketPropText(
    "首次响应", ticket.firstRespondedAt ? formatDateTime(ticket.firstRespondedAt) : "还没有"
  ));
  side.appendChild(slaBlock);

  body.append(thread, side);
  wrap.append(head, body);
  pane.appendChild(wrap);
}

function renderTicketEvent(event) {
  const item = document.createElement("div");
  item.className = "ticket-event" + (event.type === "note" ? " note" : "")
    + (event.type === "reply" ? " reply" : "");
  const icon = document.createElement("div");
  icon.className = "ticket-event-icon";
  icon.textContent = TICKET_EVENT_ICONS[event.type] || "•";
  const card = document.createElement("div");
  card.className = "ticket-event-card";
  const meta = document.createElement("div");
  meta.className = "ticket-event-meta";
  const actor = document.createElement("b");
  actor.textContent = event.actorName || "系统";
  const when = document.createElement("span");
  when.textContent = formatDateTime(event.createdAt);
  meta.append(actor, when);
  const text = document.createElement("div");
  text.textContent = ticketEventText(event);
  card.append(meta, text);
  item.append(icon, card);
  return item;
}

function renderTicketComposer(ticket) {
  const composer = document.createElement("div");
  composer.className = "ticket-composer";

  const tabs = document.createElement("div");
  tabs.className = "ticket-composer-tabs";
  const internal = document.createElement("button");
  internal.type = "button";
  internal.className = "ticket-tab" + (ticketState.commentMode === "internal" ? " active" : "");
  internal.dataset.commentMode = "internal";
  internal.textContent = "内部备注";
  const customer = document.createElement("button");
  customer.type = "button";
  customer.className = "ticket-tab" + (ticketState.commentMode === "customer" ? " active" : "");
  customer.dataset.commentMode = "customer";
  customer.textContent = "回复客户";
  customer.disabled = !ticket.conversationId;
  if (!ticket.conversationId) customer.title = "这张工单没有关联会话，只能写内部备注";
  tabs.append(internal, customer);

  const box = document.createElement("div");
  box.className = "ticket-composer-box";
  const textarea = document.createElement("textarea");
  textarea.id = "ticketCommentBody";
  textarea.placeholder = ticketState.commentMode === "customer"
    ? "回复会直接发到客户会话里"
    : "只有组内同事看得到的备注";
  textarea.maxLength = 5000;

  const bar = document.createElement("div");
  bar.className = "ticket-composer-bar";
  const hint = document.createElement("span");
  hint.className = "ticket-composer-hint";
  hint.textContent = ticketState.commentMode === "customer" ? "会发送给客户" : "仅内部可见";
  const send = document.createElement("button");
  send.type = "button";
  send.className = "primary";
  send.dataset.ticketAction = "send-comment";
  send.textContent = ticketState.commentMode === "customer" ? "发送回复" : "存备注";
  bar.append(hint, send);
  box.append(textarea, bar);
  composer.append(tabs, box);
  return composer;
}

function ticketPropText(labelText, valueText) {
  const row = document.createElement("div");
  row.className = "ticket-prop";
  const label = document.createElement("span");
  label.textContent = labelText;
  const value = document.createElement("b");
  value.textContent = valueText;
  row.append(label, value);
  return row;
}

function ticketPropSelect(labelText, id, options, value) {
  const row = document.createElement("div");
  row.className = "ticket-prop";
  const label = document.createElement("span");
  label.textContent = labelText;
  const select = document.createElement("select");
  select.id = id;
  select.className = "ticket-select";
  for (const [optionValue, optionLabel] of Object.entries(options)) {
    const option = document.createElement("option");
    option.value = optionValue;
    option.textContent = optionLabel;
    select.appendChild(option);
  }
  select.value = value;
  row.append(label, select);
  return row;
}

function renderTicketCreate() {
  const pane = $("#ticketDetailPane");
  pane.replaceChildren();

  const wrap = document.createElement("div");
  wrap.className = "ticket-detail-wrap";
  const head = document.createElement("div");
  head.className = "ticket-detail-head";
  const titleRow = document.createElement("div");
  titleRow.className = "ticket-detail-title-row";
  const title = document.createElement("h3");
  title.className = "ticket-detail-title";
  title.textContent = "新建工单";
  titleRow.appendChild(title);
  head.appendChild(titleRow);

  const body = document.createElement("div");
  body.className = "ticket-thread";
  const form = document.createElement("form");
  form.className = "ticket-create-form";
  form.id = "ticketCreateForm";

  const titleInput = document.createElement("input");
  titleInput.id = "ticketCreateTitle";
  titleInput.placeholder = "一句话说清客户的问题";
  titleInput.maxLength = 160;
  form.appendChild(ticketField("标题", titleInput));

  const description = document.createElement("textarea");
  description.id = "ticketCreateDescription";
  description.placeholder = "现象、客户诉求、已经试过什么";
  description.maxLength = 5000;
  form.appendChild(ticketField("描述", description));

  const row = document.createElement("div");
  row.className = "ticket-form-row";
  const prioritySelect = document.createElement("select");
  prioritySelect.id = "ticketCreatePriority";
  for (const [value, label] of Object.entries(TICKET_PRIORITY_LABELS)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    prioritySelect.appendChild(option);
  }
  prioritySelect.value = "p2";
  row.appendChild(ticketField("优先级", prioritySelect));

  const categorySelect = document.createElement("select");
  categorySelect.id = "ticketCreateCategory";
  for (const [value, label] of Object.entries(TICKET_CATEGORY_LABELS)) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    categorySelect.appendChild(option);
  }
  row.appendChild(ticketField("分类", categorySelect));
  form.appendChild(row);

  if (isAdminUser() && ticketState.assignees.length) {
    const assigneeSelect = document.createElement("select");
    assigneeSelect.id = "ticketCreateAssignee";
    const auto = document.createElement("option");
    auto.value = "auto";
    auto.textContent = "自动派单";
    assigneeSelect.appendChild(auto);
    for (const user of ticketState.assignees) {
      const option = document.createElement("option");
      option.value = String(user.id);
      option.textContent = user.displayName;
      assigneeSelect.appendChild(option);
    }
    form.appendChild(ticketField("负责人", assigneeSelect));
  }

  const actions = document.createElement("div");
  actions.className = "ticket-create-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ghost";
  cancel.dataset.ticketAction = "cancel-create";
  cancel.textContent = "取消";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "primary";
  submit.textContent = "创建工单";
  actions.append(cancel, submit);
  form.appendChild(actions);

  body.appendChild(form);
  wrap.append(head, body);
  pane.appendChild(wrap);
  titleInput.focus();
}

function ticketField(labelText, control) {
  const label = document.createElement("label");
  label.textContent = labelText;
  label.appendChild(control);
  return label;
}

async function submitTicketCreate() {
  const title = $("#ticketCreateTitle")?.value.trim();
  if (!title) {
    showToast("先写个标题", "error");
    return;
  }
  const assigneeValue = $("#ticketCreateAssignee")?.value;
  const body = {
    title,
    description: $("#ticketCreateDescription")?.value.trim() || "",
    priority: $("#ticketCreatePriority")?.value || "p2",
    category: $("#ticketCreateCategory")?.value || "general"
  };
  if (assigneeValue) body.assigneeId = assigneeValue === "auto" ? "auto" : Number(assigneeValue);
  try {
    const data = await api("/api/tickets", { method: "POST", body });
    showToast("工单已创建", "success");
    ticketState.mode = "empty";
    await loadTickets();
    await openTicket(data.ticket.id);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function patchTicket(id, body) {
  try {
    await api(`/api/tickets/${id}`, { method: "PATCH", body });
    showToast("已更新", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
  await loadTickets();
  await openTicket(id);
}

async function claimTicket(id) {
  try {
    await api(`/api/tickets/${id}/claim`, { method: "POST" });
    showToast("工单归你了", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
  await loadTickets();
  await openTicket(id);
}

async function deleteTicket(id) {
  if (!window.confirm("删除后不可恢复，确定删除这张工单？")) return;
  try {
    await api(`/api/tickets/${id}`, { method: "DELETE" });
    showToast("工单已删除", "success");
    ticketState.detail = null;
    ticketState.activeId = null;
    ticketState.mode = "empty";
    renderTicketDetail();
    $("#ticketModal").classList.remove("ticket-detail-active");
    await loadTickets();
    await loadTicketStats();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function sendTicketComment(id) {
  const body = $("#ticketCommentBody")?.value.trim();
  if (!body) {
    showToast("先写点内容", "error");
    return;
  }
  const visibility = ticketState.commentMode;
  try {
    await api(`/api/tickets/${id}/comments`, { method: "POST", body: { body, visibility } });
    showToast(visibility === "customer" ? "已回复客户" : "备注已保存", "success");
    ticketState.commentMode = "internal";
    await openTicket(id);
    await loadTickets();
    await loadTicketStats();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function applyBulkAssign() {
  const ids = [...ticketState.selected];
  if (!ids.length) return;
  const value = $("#ticketBulkAssignee").value;
  try {
    const data = await api("/api/tickets/batch-assign", {
      method: "POST",
      body: { ticketIds: ids, assigneeId: value === "" ? null : Number(value) }
    });
    showToast(`已派 ${data.updated ?? ids.length} 张工单`, "success");
    ticketState.selected.clear();
    await loadTickets();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function createTicketFromConversation() {
  const conversation = state.active;
  if (!conversation) return;
  try {
    const data = await api("/api/tickets", {
      method: "POST",
      body: {
        conversationId: conversation.id,
        title: `${conversation.title || "客户"} · 客服工单`
      }
    });
    showToast(`已建工单 ${data.ticket.ticketNo}`, "success");
    openTickets(data.ticket.id);
  } catch (error) {
    showToast(error.message, "error");
  }
}

function refreshTicketBadge() {
  if (!state.me || state.me.role === "viewer") return;
  api("/api/tickets?view=all&limit=1")
    .then(data => {
      ticketState.counts = data.counts || {};
      updateTicketBadge();
    })
    .catch(() => {});
}

function wireTicketEvents() {
  renderTicketFilters();

  $("#ticketsBtn")?.addEventListener("click", () => openTickets());
  $("#ticketClose")?.addEventListener("click", closeTickets);
  $("#ticketRefreshBtn")?.addEventListener("click", () => {
    Promise.all([loadTicketAssignees(), loadTickets(), loadTicketStats()]);
  });
  $("#ticketNewBtn")?.addEventListener("click", () => {
    ticketState.mode = "create";
    ticketState.activeId = null;
    renderTicketDetail();
    $("#ticketModal").classList.add("ticket-detail-active");
  });
  $("#ticketFromConversationBtn")?.addEventListener("click", createTicketFromConversation);

  $(".tickets-rail")?.addEventListener("click", event => {
    const button = event.target.closest("[data-view]");
    if (!button) return;
    ticketState.view = button.dataset.view;
    loadTickets();
  });

  $("#ticketStatusChips")?.addEventListener("click", event => {
    const button = event.target.closest("[data-ticket-status]");
    if (!button) return;
    ticketState.status = button.dataset.ticketStatus;
    renderTicketFilters();
    loadTickets();
  });

  $("#ticketPriorityChips")?.addEventListener("click", event => {
    const button = event.target.closest("[data-ticket-priority]");
    if (!button) return;
    ticketState.priority = button.dataset.ticketPriority;
    renderTicketFilters();
    loadTickets();
  });

  let searchTimer = null;
  $("#ticketSearch")?.addEventListener("input", event => {
    const value = event.target.value;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      ticketState.q = value;
      loadTickets();
    }, 300);
  });

  $("#ticketItems")?.addEventListener("click", event => {
    const check = event.target.closest("[data-ticket-check]");
    if (check) {
      const id = Number(check.dataset.ticketCheck);
      if (ticketState.selected.has(id)) ticketState.selected.delete(id);
      else ticketState.selected.add(id);
      renderTicketList();
      renderTicketBulk();
      return;
    }
    const item = event.target.closest("[data-ticket-id]");
    if (item) openTicket(Number(item.dataset.ticketId));
  });

  $("#ticketSelectAll")?.addEventListener("change", event => {
    ticketState.selected.clear();
    if (event.target.checked) {
      for (const ticket of ticketState.items) ticketState.selected.add(ticket.id);
    }
    renderTicketList();
    renderTicketBulk();
  });

  $("#ticketBulkApply")?.addEventListener("click", applyBulkAssign);
  $("#ticketBulkClear")?.addEventListener("click", () => {
    ticketState.selected.clear();
    renderTicketList();
    renderTicketBulk();
  });

  $("#ticketDetailPane")?.addEventListener("click", event => {
    const action = event.target.closest("[data-ticket-action]")?.dataset.ticketAction;
    const id = ticketState.activeId;
    const mode = event.target.closest("[data-comment-mode]")?.dataset.commentMode;
    if (mode) {
      ticketState.commentMode = mode;
      renderTicketDetail();
      return;
    }
    if (action === "claim" && id) claimTicket(id);
    else if (action === "delete" && id) deleteTicket(id);
    else if (action === "send-comment" && id) sendTicketComment(id);
    else if (action === "cancel-create") {
      ticketState.mode = "empty";
      renderTicketDetail();
      $("#ticketModal").classList.remove("ticket-detail-active");
    } else if (action === "back") {
      $("#ticketModal").classList.remove("ticket-detail-active");
    } else if (action === "open-conversation" && ticketState.detail?.ticket?.conversationId) {
      closeTickets();
      selectConversation(ticketState.detail.ticket.conversationId);
    }
  });

  $("#ticketDetailPane")?.addEventListener("change", event => {
    const id = ticketState.activeId;
    if (!id) return;
    if (event.target.id === "ticketDetailStatus") patchTicket(id, { status: event.target.value });
    else if (event.target.id === "ticketDetailPriority") patchTicket(id, { priority: event.target.value });
    else if (event.target.id === "ticketDetailAssignee") {
      patchTicket(id, { assigneeId: event.target.value === "" ? null : Number(event.target.value) });
    }
  });

  $("#ticketDetailPane")?.addEventListener("submit", event => {
    event.preventDefault();
    if (event.target.id === "ticketCreateForm") submitTicketCreate();
  });
}
