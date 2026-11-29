const TICKET_VIEWS = [
  { id: "mine", label: "我的工单", dot: false },
  { id: "unassigned", label: "未分配", dot: false },
  { id: "all", label: "全部工单", dot: false },
  { id: "overdue", label: "已超时", dot: true },
  { id: "resolved", label: "已解决", dot: false }
];

const TICKET_CATEGORIES = [
  { id: "all", label: "全部分类" },
  { id: "general", label: "其他" },
  { id: "consult", label: "咨询" },
  { id: "bug", label: "故障" },
  { id: "billing", label: "退款 / 售后" },
  { id: "complaint", label: "投诉" },
  { id: "feature", label: "功能请求" }
];

const TICKET_STATUS_LABELS = {
  new: "待受理",
  in_progress: "处理中",
  waiting_customer: "待客户",
  resolved: "已解决",
  closed: "已关闭"
};

const TICKET_PRIORITY_LABELS = {
  p0: "P0 紧急",
  p1: "P1 高",
  p2: "P2 普通",
  p3: "P3 低"
};

function ticketStatusLabel(status) {
  return TICKET_STATUS_LABELS[status] || status;
}

function ticketPriorityLabel(priority) {
  return TICKET_PRIORITY_LABELS[priority] || priority;
}

function ticketCategoryLabel(category) {
  return (TICKET_CATEGORIES.find(item => item.id === category) || {}).label || category;
}

function ticketDuration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function ticketSlaDisplay(ticket) {
  if (!ticket) return { text: "", className: "" };
  if (ticket.status === "resolved" || ticket.status === "closed") {
    return { text: ticket.status === "resolved" ? "已解决" : "已关闭", className: "" };
  }
  const now = Date.now();
  const firstDue = ticket.firstResponseDueAt ? new Date(ticket.firstResponseDueAt).getTime() : 0;
  const resolutionDue = ticket.resolutionDueAt ? new Date(ticket.resolutionDueAt).getTime() : 0;
  const useFirst = !ticket.firstRespondedAt && firstDue && firstDue < now;
  const due = useFirst ? firstDue : resolutionDue;
  if (!due) return { text: "未设置 SLA", className: "" };
  const diff = due - now;
  if (diff < 0) return { text: `已超时 ${ticketDuration(-diff)}`, className: "over" };
  return { text: `剩余 ${ticketDuration(diff)}`, className: diff < 3600000 ? "warn" : "" };
}

function ticketEventText(event) {
  const from = event.fromValue ? ticketStatusLabel(event.fromValue) : "";
  const to = event.toValue ? ticketStatusLabel(event.toValue) : "";
  if (event.type === "status") return `状态：${from} → ${to}`;
  if (event.type === "priority") return `优先级：${ticketPriorityLabel(event.fromValue)} → ${ticketPriorityLabel(event.toValue)}`;
  if (event.type === "assignee") return event.toValue ? "负责人已更新" : "工单已取消分配";
  if (event.type === "auto_assigned") return event.body || "系统自动派单";
  if (event.type === "claimed") return event.body || "客服领取工单";
  if (event.type === "escalated") return event.body || "SLA 超时自动升级";
  if (event.type === "category") return `分类：${ticketCategoryLabel(event.fromValue)} → ${ticketCategoryLabel(event.toValue)}`;
  if (event.type === "title") return "标题已更新";
  if (event.type === "description") return "客户问题描述已更新";
  if (event.type === "tags") return "标签已更新";
  return event.body || "工单已更新";
}

function ticketEventClass(event) {
  if (event.type === "reply") return "reply";
  if (event.type === "note") return "note";
  return "";
}

function ticketEventIcon(event) {
  if (event.type === "reply") return "↗";
  if (event.type === "note") return "✎";
  if (event.type === "created") return "+";
  if (event.type === "auto_assigned") return "⇄";
  if (event.type === "claimed") return "✓";
  if (event.type === "escalated") return "!";
  if (event.type === "status") return "→";
  return "•";
}

function ticketAssigneeOptions(selectedId, { allowAuto = false } = {}) {
  const current = selectedId === null || selectedId === undefined ? "" : String(selectedId);
  const people = state.me?.role === "admin"
    ? state.tickets.assignees
    : state.tickets.assignees.filter(user => user.id === state.me?.id);
  const options = [];
  if (state.me?.role === "admin" || current === "") {
    options.push(`<option value=""${current === "" ? " selected" : ""}>未分配</option>`);
  }
  if (allowAuto && state.me?.role === "admin") {
    options.push(`<option value="auto"${current === "auto" ? " selected" : ""}>自动分配（按设置）</option>`);
  }
  for (const person of people) {
    options.push(`<option value="${person.id}"${String(person.id) === current ? " selected" : ""}>${escapeHtml(person.displayName || person.username)}</option>`);
  }
  return options.join("");
}

async function loadTicketAssignees() {
  if (state.tickets.assignees.length) return state.tickets.assignees;
  try {
    const data = await api("/api/tickets/assignees");
    state.tickets.assignees = data.assignees || [];
  } catch {
    state.tickets.assignees = [];
  }
  return state.tickets.assignees;
}

function updateTicketBadge() {
  const counts = state.tickets.summary?.counts || state.tickets.counts || {};
  const open = Number(counts.open || 0);
  const badge = $("#ticketsBadge");
  if (!badge) return;
  badge.hidden = open <= 0;
  badge.textContent = open > 99 ? "99+" : String(open);
}

async function loadTicketSummary() {
  if (!state.me || state.me.role === "viewer") return;
  try {
    const data = await api("/api/tickets/stats");
    state.tickets.summary = data.stats || null;
    state.tickets.counts = data.stats?.counts || state.tickets.counts;
    updateTicketBadge();
    if (!$("#ticketsModal").hidden) {
      renderTicketViews();
      renderTicketSlaSummary();
    }
  } catch {}
}

async function loadTickets(options = {}) {
  if (!state.me || state.me.role === "viewer") return;
  const filters = state.tickets.filters;
  const params = new URLSearchParams({
    view: filters.view,
    status: filters.status,
    priority: filters.priority,
    category: filters.category,
    limit: "100"
  });
  if (filters.q) params.set("q", filters.q);
  if (!options.silent) state.tickets.loading = true;
  try {
    const data = await api(`/api/tickets?${params.toString()}`);
    state.tickets.items = data.items || [];
    state.tickets.total = data.total || 0;
    state.tickets.counts = data.counts || state.tickets.counts;
    const visibleIds = new Set(state.tickets.items.map(item => item.id));
    state.tickets.selectedIds = state.tickets.selectedIds.filter(id => visibleIds.has(id));
    if (data.filters) state.tickets.filters = { ...state.tickets.filters, ...data.filters };
    renderTicketViews();
    renderTicketCategories();
    renderTicketFilterChips();
    renderTicketSlaSummary();
    renderTicketList();
    updateTicketBadge();
    if (!state.tickets.activeId && options.selectFirst && state.tickets.items.length) {
      await loadTicket(state.tickets.items[0].id);
    }
  } catch (error) {
    if (!options.silent) showToast(error.message, "error");
  } finally {
    state.tickets.loading = false;
  }
}

function renderTicketViews() {
  const box = $("#ticketViews");
  if (!box) return;
  box.replaceChildren();
  const counts = state.tickets.counts || {};
  for (const view of TICKET_VIEWS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-view" + (state.tickets.filters.view === view.id ? " active" : "");
    if (view.dot) {
      const dot = document.createElement("span");
      dot.className = "ticket-view-dot";
      button.appendChild(dot);
    }
    button.appendChild(document.createTextNode(view.label));
    const count = document.createElement("span");
    count.className = "ticket-view-count";
    count.textContent = String(counts[view.id] ?? 0);
    button.appendChild(count);
    button.addEventListener("click", async () => {
      state.tickets.filters.view = view.id;
      state.tickets.activeId = null;
      state.tickets.active = null;
      state.tickets.events = [];
      await loadTickets({ selectFirst: true });
      renderTicketDetail();
    });
    box.appendChild(button);
  }
}

function renderTicketCategories() {
  const box = $("#ticketCategories");
  if (!box) return;
  box.replaceChildren();
  for (const category of TICKET_CATEGORIES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-view" + (state.tickets.filters.category === category.id ? " active" : "");
    button.textContent = category.label;
    button.addEventListener("click", async () => {
      state.tickets.filters.category = category.id;
      await loadTickets({ selectFirst: !state.tickets.activeId });
    });
    box.appendChild(button);
  }
}

function renderTicketSlaSummary() {
  const box = $("#ticketSlaSummary");
  if (!box) return;
  const stats = state.tickets.summary;
  const counts = stats?.counts || state.tickets.counts || {};
  const resolvedToday = Number(stats?.resolvedToday || 0);
  const overdue = Number(counts.overdue || 0);
  const open = Number(counts.open || 0);
  box.innerHTML = `<strong>今日工单</strong>已解决 ${resolvedToday} 个 · 处理中 ${open} 个` +
    `<div class="ticket-sla-bar"><i style="width:${open ? Math.max(8, Math.round((open - overdue) / open * 100)) : 0}%"></i></div>` +
    `<span>${overdue ? `${overdue} 个工单已超时` : "当前没有超时工单"}</span>`;
}

function renderTicketFilterChips() {
  const box = $("#ticketFilterChips");
  if (!box) return;
  const chips = [
    { label: "全部", status: "all", priority: "all" },
    { label: "P0/P1", status: "all", priority: "p01" },
    { label: "待受理", status: "new", priority: "all" },
    { label: "处理中", status: "in_progress", priority: "all" },
    { label: "待客户", status: "waiting_customer", priority: "all" },
    { label: "已解决", status: "resolved", priority: "all" }
  ];
  box.replaceChildren();
  for (const chip of chips) {
    const active = chip.priority === "p01"
      ? state.tickets.filters.priority === "p01"
      : state.tickets.filters.status === chip.status && state.tickets.filters.priority === "all";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-chip" + (active ? " active" : "");
    button.textContent = chip.label;
    button.addEventListener("click", async () => {
      state.tickets.filters.status = chip.status;
      state.tickets.filters.priority = chip.priority;
      await loadTickets({ selectFirst: !state.tickets.activeId });
    });
    box.appendChild(button);
  }
}

function renderTicketList() {
  const list = $("#ticketList");
  if (!list) return;
  list.replaceChildren();
  $("#ticketListCount").textContent = `${state.tickets.total || state.tickets.items.length} 个工单`;
  const selectable = state.me?.role === "admin";
  $("#ticketSelectAllWrap").hidden = !selectable || !state.tickets.items.length;
  if (!state.tickets.items.length) {
    const empty = document.createElement("div");
    empty.className = "ticket-empty";
    empty.innerHTML = "<strong>没有工单</strong><span>切换视图或新建一个工单。</span>";
    list.appendChild(empty);
    renderTicketBulkBar();
    return;
  }
  for (const ticket of state.tickets.items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ticket-item" + (ticket.id === state.tickets.activeId ? " active" : "");
    if (selectable) button.classList.add("ticket-selectable");
    const sla = ticketSlaDisplay(ticket);
    const assignee = ticket.assigneeName
      ? `<span class="ticket-mini-avatar">${escapeHtml(ticket.assigneeName.slice(0, 1))}</span><span>${escapeHtml(ticket.assigneeName)}</span>`
      : `<span class="ticket-unassigned">未分配</span>`;
    const selected = state.tickets.selectedIds.includes(ticket.id);
    const check = selectable
      ? `<span class="ticket-check ${selected ? "checked" : ""}" role="checkbox" tabindex="0" aria-checked="${selected}" aria-label="选择 ${escapeHtml(ticket.ticketNo)}"></span>`
      : "";
    button.innerHTML = `${check}
      <div class="ticket-item-top">
        <span class="ticket-item-no">${escapeHtml(ticket.ticketNo)}</span>
        <span class="ticket-pill ticket-priority-${ticket.priority}">${ticketPriorityLabel(ticket.priority)}</span>
        <span class="ticket-pill ticket-status-${ticket.status}">${ticketStatusLabel(ticket.status)}</span>
      </div>
      <p class="ticket-item-title">${escapeHtml(ticket.title)}</p>
      <div class="ticket-item-sub">
        <span>${escapeHtml(ticket.requesterName || "客户")}</span><span>·</span>
        <span>${escapeHtml(ticket.accountLabel || channelLabel(ticket.conversationChannel || "telegram"))}</span>
      </div>
      <div class="ticket-item-foot">
        <span class="ticket-sla ${sla.className}">${escapeHtml(sla.text)}</span>
        <span>${escapeHtml(conversationTime(ticket.updatedAt))}</span>
        <span class="ticket-item-assignee">${assignee}</span>
      </div>`;
    if (selectable) {
      const checkEl = button.querySelector(".ticket-check");
      const toggle = event => {
        event.preventDefault();
        event.stopPropagation();
        toggleTicketSelection(ticket.id, !state.tickets.selectedIds.includes(ticket.id));
      };
      checkEl.addEventListener("click", toggle);
      checkEl.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      });
    }
    button.addEventListener("click", () => loadTicket(ticket.id));
    list.appendChild(button);
  }
  renderTicketBulkBar();
}

function toggleTicketSelection(ticketId, checked) {
  const selected = new Set(state.tickets.selectedIds);
  if (checked) selected.add(ticketId);
  else selected.delete(ticketId);
  state.tickets.selectedIds = [...selected];
  renderTicketBulkBar();
}

function renderTicketBulkBar() {
  const bar = $("#ticketBulkBar");
  const select = $("#ticketBulkAssignee");
  const selectAll = $("#ticketSelectAll");
  if (!bar || !select || !selectAll) return;
  const admin = state.me?.role === "admin";
  if (!admin) {
    state.tickets.selectedIds = [];
    bar.hidden = true;
    $("#ticketSelectAllWrap").hidden = true;
    return;
  }
  const selected = state.tickets.selectedIds;
  const items = state.tickets.items || [];
  bar.hidden = selected.length === 0;
  $("#ticketSelectedCount").textContent = `${selected.length} 个已选`;
  selectAll.checked = Boolean(items.length) && selected.length === items.length;
  selectAll.indeterminate = selected.length > 0 && selected.length < items.length;
  $("#ticketSelectAllWrap").hidden = !items.length;
  $("#ticketBulkAssign").disabled = selected.length === 0;

  const previous = select.value;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "选择客服";
  select.appendChild(placeholder);
  for (const person of state.tickets.assignees || []) {
    const option = document.createElement("option");
    option.value = String(person.id);
    option.textContent = person.role === "admin"
      ? `${person.displayName || person.username}（管理员）`
      : (person.displayName || person.username);
    select.appendChild(option);
  }
  select.value = [...select.options].some(option => option.value === previous) ? previous : "";
}

async function batchAssignTickets() {
  const ids = state.tickets.selectedIds.slice();
  const assigneeId = $("#ticketBulkAssignee")?.value || "";
  if (!ids.length) return;
  if (!assigneeId) {
    showToast("先选择要派给哪位客服", "error");
    return;
  }
  const person = (state.tickets.assignees || []).find(item => String(item.id) === String(assigneeId));
  const button = $("#ticketBulkAssign");
  if (button) button.disabled = true;
  try {
    const result = await api("/api/tickets/batch-assign", {
      method: "POST",
      body: { ticketIds: ids, assigneeId: Number(assigneeId) }
    });
    state.tickets.selectedIds = [];
    await loadTickets({ silent: true });
    if (state.tickets.activeId) await loadTicket(state.tickets.activeId);
    await loadTicketSummary();
    renderTicketList();
    showToast(`已批量派单 ${result.updated || 0} 个工单${person ? `给 ${person.displayName || person.username}` : ""}`, "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function loadTicket(id) {
  if (!id) return;
  try {
    const data = await api(`/api/tickets/${id}`);
    state.tickets.activeId = data.ticket.id;
    state.tickets.active = data.ticket;
    state.tickets.events = data.events || [];
    state.tickets.composerMode = "reply";
    if (window.matchMedia("(max-width: 820px)").matches) {
      $("#ticketsModal").classList.add("ticket-detail-active");
    }
    renderTicketList();
    renderTicketDetail();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function openTickets(options = {}) {
  if (!state.me || state.me.role === "viewer") return;
  $("#ticketsModal").hidden = false;
  if (state.me.role === "admin" && !state.ticketAssignment) {
    await loadTicketAssignmentSettings();
  }
  await loadTicketAssignees();
  await Promise.all([loadTickets({ silent: true }), loadTicketSummary()]);
  const mobile = window.matchMedia("(max-width: 820px)").matches;
  const activeExists = state.tickets.activeId && state.tickets.items.some(item => item.id === state.tickets.activeId);
  if (options.ticketId) {
    await loadTicket(options.ticketId);
  } else if (activeExists && !mobile) {
    await loadTicket(state.tickets.activeId);
  } else {
    state.tickets.activeId = null;
    state.tickets.active = null;
    state.tickets.events = [];
    $("#ticketsModal").classList.remove("ticket-detail-active");
    if (!mobile && state.tickets.items.length) await loadTicket(state.tickets.items[0].id);
    else renderTicketDetail();
  }
}

function renderTicketDetail() {
  const box = $("#ticketDetail");
  if (!box) return;
  const ticket = state.tickets.active;
  if (!ticket) {
    box.innerHTML = '<div class="ticket-empty"><strong>选择左侧工单</strong><span>查看客户问题、处理记录和关联会话。</span></div>';
    return;
  }
  const sla = ticketSlaDisplay(ticket);
  const events = state.tickets.events || [];
  const eventHtml = events.map(event => {
    const text = event.type === "reply" || event.type === "note" ? event.body : ticketEventText(event);
    return `<div class="ticket-event ${ticketEventClass(event)}">
      <div class="ticket-event-icon">${ticketEventIcon(event)}</div>
      <div class="ticket-event-card">
        <div class="ticket-event-meta"><b>${escapeHtml(event.actorName || "系统")}</b><span>${escapeHtml(conversationTime(event.createdAt))}</span>${event.visibility === "customer" ? "<span>已发送给客户</span>" : event.visibility === "internal" ? "<span>仅内部可见</span>" : ""}</div>
        ${escapeHtml(text)}
      </div>
    </div>`;
  }).join("") || '<div class="ticket-event"><div class="ticket-event-icon">•</div><div class="ticket-event-card">暂无记录。</div></div>';
  const tags = (ticket.tags || []).map(tag => `<span class="ticket-tag">${escapeHtml(tag)}</span>`).join("");
  const terminal = ticket.status === "resolved" || ticket.status === "closed";
  const statusOptions = Object.entries(TICKET_STATUS_LABELS).map(([value, label]) =>
    `<option value="${value}"${ticket.status === value ? " selected" : ""}>${label}</option>`
  ).join("");
  const priorityOptions = Object.entries(TICKET_PRIORITY_LABELS).map(([value, label]) =>
    `<option value="${value}"${ticket.priority === value ? " selected" : ""}>${label}</option>`
  ).join("");
  const categoryOptions = TICKET_CATEGORIES.filter(item => item.id !== "all").map(item =>
    `<option value="${item.id}"${ticket.category === item.id ? " selected" : ""}>${item.label}</option>`
  ).join("");
  const assigneeOptions = ticketAssigneeOptions(ticket.assigneeId);
  const conversationCard = ticket.conversationId
    ? `<div class="ticket-link-card"><strong>${escapeHtml(ticket.conversationTitle || "关联会话")}</strong><span>${escapeHtml(ticket.accountLabel || channelLabel(ticket.conversationChannel || "telegram"))}</span><button data-ticket-action="conversation">在收件箱中打开</button></div>`
    : `<div class="ticket-link-card"><strong>未关联会话</strong><span>只能写内部备注，不能直接回复客户。</span></div>`;
  box.innerHTML = `
    <div class="ticket-detail-wrap">
      <div class="ticket-detail-head">
        <div class="ticket-detail-crumb"><button class="ticket-mobile-back" data-ticket-action="back" type="button">‹ 返回列表</button><span>${escapeHtml(ticket.ticketNo)}</span><span>·</span><span>${escapeHtml(ticket.accountLabel || channelLabel(ticket.conversationChannel || "telegram"))}</span><span>·</span><span>创建于 ${escapeHtml(conversationTime(ticket.createdAt))}</span></div>
        <div class="ticket-detail-title-row">
          <h2 class="ticket-detail-title">${escapeHtml(ticket.title)}</h2>
          <div class="ticket-detail-actions">
            ${ticket.conversationId ? '<button class="ghost" data-ticket-action="conversation" type="button">打开会话</button>' : ""}
            ${!ticket.assigneeId && !terminal ? '<button class="primary" data-ticket-action="claim" type="button">领取工单</button>' : ""}
            ${terminal ? '<button class="ghost" data-ticket-action="reopen" type="button">重新打开</button>' : '<button class="primary" data-ticket-action="resolve" type="button">标记解决</button>'}
            ${state.me.role === "admin" ? '<button class="ghost danger" data-ticket-action="delete" type="button">删除</button>' : ""}
          </div>
        </div>
        <div class="ticket-detail-badges">
          <span class="ticket-pill ticket-priority-${ticket.priority}">${ticketPriorityLabel(ticket.priority)}</span>
          <span class="ticket-pill ticket-status-${ticket.status}">${ticketStatusLabel(ticket.status)}</span>
          <span class="ticket-sla ${sla.className}">${escapeHtml(sla.text)}</span>
          <span class="ticket-tag">${ticketCategoryLabel(ticket.category)}</span>
        </div>
      </div>
      <div class="ticket-detail-body">
        <div class="ticket-thread">
          <p class="ticket-section-label">客户问题</p>
          <div class="ticket-description">${escapeHtml(ticket.description || "暂无描述")}</div>
          <div class="ticket-timeline">${eventHtml}</div>
          <div class="ticket-composer">
            <div class="ticket-composer-tabs">
              <button class="ticket-tab ${state.tickets.composerMode === "reply" ? "active" : ""}" data-ticket-composer="reply" type="button">回复客户</button>
              <button class="ticket-tab ${state.tickets.composerMode === "note" ? "active" : ""}" data-ticket-composer="note" type="button">内部备注</button>
            </div>
            <div class="ticket-composer-box">
              <textarea id="ticketCommentInput" maxlength="5000" placeholder="${state.tickets.composerMode === "reply" ? "输入回复，发送后会同步到关联会话…" : "写一条仅团队内部可见的备注…"}"></textarea>
              <div class="ticket-composer-bar">
                <span class="ticket-composer-hint" id="ticketComposerHint">${terminal ? "工单已结束，可重新打开后继续回复" : ticket.conversationId ? "回复会同步到客户会话" : "未关联会话，只能写内部备注"}</span>
                <button class="primary" id="ticketSendComment" type="button">${state.tickets.composerMode === "reply" ? "发送" : "保存备注"}</button>
              </div>
            </div>
          </div>
        </div>
        <aside class="ticket-side">
          <div class="ticket-side-block">
            <h4>工单属性</h4>
            <div class="ticket-prop"><span>状态</span><select id="ticketStatusSelect" class="ticket-select">${statusOptions}</select></div>
            <div class="ticket-prop"><span>优先级</span><select id="ticketPrioritySelect" class="ticket-select">${priorityOptions}</select></div>
            <div class="ticket-prop"><span>负责人</span><select id="ticketAssigneeSelect" class="ticket-select">${assigneeOptions}</select></div>
            <div class="ticket-prop"><span>分类</span><select id="ticketCategorySelect" class="ticket-select">${categoryOptions}</select></div>
            <div class="ticket-prop"><span>首次响应</span><b>${ticket.firstRespondedAt ? escapeHtml(conversationTime(ticket.firstRespondedAt)) : "尚未响应"}</b></div>
            <div class="ticket-prop"><span>解决时限</span><b>${ticket.resolutionDueAt ? escapeHtml(conversationTime(ticket.resolutionDueAt)) : "未设置"}</b></div>
          </div>
          <div class="ticket-side-block">
            <h4>客户</h4>
            <div class="ticket-customer-card">
              <div class="ticket-customer-top"><div class="ticket-customer-avatar">${escapeHtml((ticket.requesterName || "客").slice(0, 1))}</div><div><strong>${escapeHtml(ticket.requesterName || "客户")}</strong><span>${escapeHtml(ticket.requesterHandle || ticket.accountLabel || "渠道客户")}</span></div></div>
              <div class="ticket-tags">${tags}</div>
            </div>
          </div>
          <div class="ticket-side-block"><h4>关联会话</h4>${conversationCard}</div>
        </aside>
      </div>
    </div>`;
  box.querySelectorAll("[data-ticket-action]").forEach(button => {
    button.addEventListener("click", () => handleTicketAction(button.dataset.ticketAction));
  });
  box.querySelectorAll("[data-ticket-composer]").forEach(button => {
    button.addEventListener("click", () => {
      state.tickets.composerMode = button.dataset.ticketComposer;
      box.querySelectorAll("[data-ticket-composer]").forEach(item => item.classList.toggle("active", item === button));
      const input = $("#ticketCommentInput");
      if (input) input.placeholder = state.tickets.composerMode === "reply" ? "输入回复，发送后会同步到关联会话…" : "写一条仅团队内部可见的备注…";
      const send = $("#ticketSendComment");
      if (send) send.textContent = state.tickets.composerMode === "reply" ? "发送" : "保存备注";
    });
  });
  $("#ticketStatusSelect")?.addEventListener("change", event => patchTicket({ status: event.target.value }));
  $("#ticketPrioritySelect")?.addEventListener("change", event => patchTicket({ priority: event.target.value }));
  $("#ticketAssigneeSelect")?.addEventListener("change", event => patchTicket({ assigneeId: event.target.value || null }));
  $("#ticketCategorySelect")?.addEventListener("change", event => patchTicket({ category: event.target.value }));
  $("#ticketSendComment")?.addEventListener("click", sendTicketComment);
}

async function handleTicketAction(action) {
  const ticket = state.tickets.active;
  if (!ticket) return;
  if (action === "back") {
    $("#ticketsModal").classList.remove("ticket-detail-active");
    return;
  }
  if (action === "conversation") return openTicketConversation(ticket.conversationId);
  if (action === "claim") {
    try {
      await api(`/api/tickets/${ticket.id}/claim`, { method: "POST", body: {} });
      await loadTicket(ticket.id);
      await loadTickets({ silent: true });
      await Promise.all([loadTicketSummary(), loadConversations({ silent: true })]);
      showToast("工单已领取", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "resolve") return patchTicket({ status: "resolved" });
  if (action === "reopen") return patchTicket({ status: "in_progress" });
  if (action === "delete") {
    if (!window.confirm(`确定删除工单 ${ticket.ticketNo}？`)) return;
    try {
      await api(`/api/tickets/${ticket.id}`, { method: "DELETE" });
      state.tickets.activeId = null;
      state.tickets.active = null;
      state.tickets.events = [];
      renderTicketDetail();
      await loadTickets({ silent: true });
      await Promise.all([loadTicketSummary(), loadConversations({ silent: true })]);
      showToast("工单已删除", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  }
}

async function patchTicket(payload) {
  if (!state.tickets.activeId) return;
  try {
    const data = await api(`/api/tickets/${state.tickets.activeId}`, { method: "PATCH", body: payload });
    state.tickets.active = data.ticket;
    state.tickets.events = (await api(`/api/tickets/${data.ticket.id}`)).events || state.tickets.events;
    renderTicketDetail();
    await loadTickets({ silent: true });
    await Promise.all([loadTicketSummary(), loadConversations({ silent: true })]);
    showToast("工单已更新", "success");
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function sendTicketComment() {
  const ticket = state.tickets.active;
  const input = $("#ticketCommentInput");
  if (!ticket || !input) return;
  const body = input.value.trim();
  if (!body) {
    showToast("先输入内容", "error");
    return;
  }
  const button = $("#ticketSendComment");
  if (button) button.disabled = true;
  try {
    await api(`/api/tickets/${ticket.id}/comments`, {
      method: "POST",
      body: { body, visibility: state.tickets.composerMode === "reply" ? "customer" : "internal" }
    });
    input.value = "";
    await loadTicket(ticket.id);
    await loadTickets({ silent: true });
    await Promise.all([loadTicketSummary(), loadConversations({ silent: true })]);
    showToast(state.tickets.composerMode === "reply" ? "已发送给客户，并同步到会话" : "内部备注已保存", "success");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
}

function openTicketConversation(conversationId) {
  if (!conversationId) return;
  $("#ticketsModal").hidden = true;
  void (async () => {
    try {
      let conversation = state.conversations.find(item => item.id === conversationId);
      if (!conversation) {
        const data = await api(`/api/conversations/${conversationId}`);
        conversation = data.conversation;
        upsertConversation(conversation);
        renderConversationList();
      }
      await selectConversation(conversationId);
    } catch (error) {
      showToast(error.message, "error");
    }
  })();
}

async function openTicketCreate(conversation = null) {
  await loadTicketAssignees();
  const form = $("#ticketCreateForm");
  if (!form) return;
  form.reset();
  $("#ticketCreateError").hidden = true;
  $("#ticketCreateConversationId").value = conversation ? String(conversation.id) : "";
  const titleInput = $("#ticketCreateTitle");
  const descInput = $("#ticketCreateDescription");
  if (conversation) {
    titleInput.value = `${conversation.title || "客户"} · 客服工单`.slice(0, 160);
    descInput.value = `来自 ${channelLabel(conversation.channel)} 会话。\n${conversation.lastMessagePreview || "客户发起了新的问题。"}`;
    $("#ticketCreateContext").hidden = false;
    $("#ticketCreateContext").textContent = `已关联会话：${conversation.title || "客户"} · ${conversation.accountLabel || conversation.accountName || channelLabel(conversation.channel)}`;
    $("#ticketCreateSubtitle").textContent = "工单会关联当前会话，回复客户时会自动发到会话里。";
  } else {
    titleInput.value = "";
    descInput.value = "";
    $("#ticketCreateContext").hidden = true;
    $("#ticketCreateSubtitle").textContent = "把需要跟进的问题记录成工单。";
  }
  $("#ticketCreateAssigneeWrap").hidden = state.me.role !== "admin";
  const autoAssign = state.me.role === "admin" && Boolean(state.ticketAssignment?.enabled);
  const defaultAssignee = autoAssign ? "auto" : (conversation?.assigneeId || state.me.id);
  $("#ticketCreateAssignee").innerHTML = ticketAssigneeOptions(defaultAssignee, { allowAuto: true });
  $("#ticketCreateModal").hidden = false;
  setTimeout(() => titleInput.focus(), 30);
}

async function submitTicketCreate(event) {
  event.preventDefault();
  const errorBox = $("#ticketCreateError");
  errorBox.hidden = true;
  const conversationId = $("#ticketCreateConversationId").value;
  const payload = {
    title: $("#ticketCreateTitle").value.trim(),
    description: $("#ticketCreateDescription").value.trim(),
    priority: $("#ticketCreatePriority").value,
    category: $("#ticketCreateCategory").value
  };
  if (state.me.role === "admin") {
    const assignee = $("#ticketCreateAssignee").value;
    if (assignee !== "auto") payload.assigneeId = assignee ? Number(assignee) : null;
  }
  try {
    const data = conversationId
      ? await api(`/api/conversations/${conversationId}/tickets`, { method: "POST", body: payload })
      : await api("/api/tickets", { method: "POST", body: payload });
    $("#ticketCreateModal").hidden = true;
    state.tickets.filters = {
      view: state.me.role === "admin" ? "all" : "mine",
      status: "all",
      priority: "all",
      category: "all",
      q: ""
    };
    if (conversationId) await loadConversations({ silent: true });
    await openTickets({ ticketId: data.ticket.id });
    showToast("工单已创建", "success");
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
}
