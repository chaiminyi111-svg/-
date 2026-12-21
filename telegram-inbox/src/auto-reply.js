const { getSetting, setSetting } = require("./db");
const { getConversationById } = require("./store");
const { nowIso } = require("./util");
const { isAfterHours } = require("./ai");

const TRIGGERS = [
  { code: "offline", label: "没有客服在线时" },
  { code: "after_hours", label: "非工作时间（用 AI 那套上下班时间）" },
  { code: "always", label: "每条新消息都回" }
];
const TRIGGER_CODES = TRIGGERS.map(item => item.code);
const DEFAULT_TEXT = "您好，客服现在不在线，看到消息会第一时间回复您，请稍等～";
const DEFAULT_COOLDOWN_MINUTES = 60;
const MAX_TEXT_LENGTH = 500;
const MAX_COOLDOWN_MINUTES = 24 * 60;
// 历史补录（断线重连、WhatsApp 重推）不能自动回复，否则等于给老客户群发
const DEFAULT_FRESH_MINUTES = 10;
// 员工只能开/关：on / off 是手动，auto 是跟着在线人数走
const STAFF_SWITCH_STATES = ["auto", "on", "off"];

class AutoReplyError extends Error {
  constructor(message, code = "AUTO_REPLY_ERROR") {
    super(message);
    this.name = "AutoReplyError";
    this.code = code;
  }
}

function parseBool(value) {
  return [true, 1, "1", "true", "on", "yes"].includes(
    typeof value === "string" ? value.trim().toLowerCase() : value
  );
}

function normalizeTrigger(value) {
  const code = String(value || "").trim().toLowerCase();
  return TRIGGER_CODES.includes(code) ? code : "offline";
}

function createAutoReplyService({ db, config = {}, logger, broadcaster, sendReply, ai }) {
  const stored = key => getSetting(db, "auto_reply_" + key, null);

  let enabled = stored("enabled") !== null ? parseBool(stored("enabled")) : parseBool(config.autoReplyEnabled);
  let text = stored("text") !== null ? String(stored("text")) : String(config.autoReplyText || DEFAULT_TEXT);
  let trigger = normalizeTrigger(stored("trigger") ?? config.autoReplyTrigger);
  let cooldownMinutes = normalizeCooldown(
    stored("cooldown_minutes") !== null ? stored("cooldown_minutes") : config.autoReplyCooldownMinutes
  );
  // 没人上线自动开、有人上线自动关；员工的手动开关会被在线状态变化清掉
  let followPresence = stored("follow_presence") !== null
    ? parseBool(stored("follow_presence"))
    : parseBool(config.autoReplyFollowPresence ?? true);
  let staffSwitch = normalizeStaffSwitch(stored("staff_switch"));
  let staffSwitchBy = String(stored("staff_switch_by") || "");
  let staffSwitchAt = String(stored("staff_switch_at") || "");
  let lastOnlineBucket = null;
  const freshMs = Math.max(Number(config.autoReplyFreshMinutes ?? DEFAULT_FRESH_MINUTES), 1) * 60 * 1000;
  const systemUser = { id: null, username: "auto_reply", displayName: "自动回复", role: "system" };

  function normalizeStaffSwitch(value) {
    const next = String(value || "").trim().toLowerCase();
    return STAFF_SWITCH_STATES.includes(next) ? next : "auto";
  }

  function normalizeCooldown(value) {
    const minutes = Number(value);
    if (!Number.isFinite(minutes) || minutes <= 0) return DEFAULT_COOLDOWN_MINUTES;
    return Math.min(Math.round(minutes), MAX_COOLDOWN_MINUTES);
  }

  function workHours() {
    return {
      workStart: getSetting(db, "ai_work_start", config.aiWorkStart || "09:00"),
      workEnd: getSetting(db, "ai_work_end", config.aiWorkEnd || "18:00"),
      workTimezone: getSetting(db, "ai_work_timezone", config.aiWorkTimezone || "Asia/Shanghai")
    };
  }

  function status() {
    const resolved = resolve();
    return {
      enabled,
      active: resolved.active,
      source: resolved.source,
      reason: resolved.reason,
      onlineStaff: resolved.online,
      followPresence,
      staffSwitch,
      staffSwitchBy,
      staffSwitchAt,
      text,
      trigger,
      triggers: TRIGGERS,
      cooldownMinutes,
      maxTextLength: MAX_TEXT_LENGTH,
      workHours: workHours()
    };
  }

  // 现在到底会不会自动回：总开关 > 员工手动开关 > 在线人数
  function resolve() {
    const online = onlineStaffCount();
    if (!enabled) return { active: false, online, source: "master", reason: "总开关被超级管理员关闭" };
    if (staffSwitch === "off") {
      return { active: false, online, source: "staff", reason: `${staffSwitchBy || "同事"}手动关闭` };
    }
    if (staffSwitch === "on") {
      return { active: true, online, source: "staff", reason: `${staffSwitchBy || "同事"}手动开启` };
    }
    // 只有「没有客服在线时」这一档才跟着在线人数走；「每条都回」「非工作时间」按各自规则
    if (followPresence && trigger === "offline") {
      return online === 0
        ? { active: true, online, source: "presence", reason: "没有客服在线，自动开启" }
        : { active: false, online, source: "presence", reason: `有客服在线（${online} 人），自动暂停` };
    }
    return { active: true, online, source: "manual", reason: "已开启" };
  }

  // 员工自己开/关，内容他们改不了
  function setStaffSwitch(value, actor) {
    const next = normalizeStaffSwitch(value);
    if (String(value || "").trim().toLowerCase() !== next) {
      throw new AutoReplyError("自动回复开关状态不正确", "INVALID_SWITCH");
    }
    if (next === "on" && !text) {
      throw new AutoReplyError("超级管理员还没设置自动回复内容，先让他填", "TEXT_REQUIRED");
    }
    staffSwitch = next;
    staffSwitchBy = next === "auto" ? "" : (actor?.displayName || actor?.username || "");
    staffSwitchAt = next === "auto" ? "" : nowIso();
    setSetting(db, "auto_reply_staff_switch", staffSwitch);
    setSetting(db, "auto_reply_staff_switch_by", staffSwitchBy);
    setSetting(db, "auto_reply_staff_switch_at", staffSwitchAt);
    logger?.info(`自动回复员工开关：${staffSwitch}（${staffSwitchBy || "系统"}）`);
    return status();
  }

  // 在线人数 0 <-> 有人 变了，就把员工的手动开关清回 auto：
  // 没人上线自动开，有人上线自动取消
  function handlePresenceChange() {
    const online = onlineStaffCount();
    const bucket = online > 0 ? "online" : "offline";
    const previous = lastOnlineBucket;
    lastOnlineBucket = bucket;
    if (!previous || previous === bucket) return { bucket, previous, changed: false };
    const cleared = staffSwitch !== "auto";
    if (cleared) {
      staffSwitch = "auto";
      staffSwitchBy = "";
      staffSwitchAt = "";
      setSetting(db, "auto_reply_staff_switch", staffSwitch);
      setSetting(db, "auto_reply_staff_switch_by", "");
      setSetting(db, "auto_reply_staff_switch_at", "");
      logger?.info(`在线人数变化（${previous} → ${bucket}），员工手动开关已清回跟随在线状态`);
    }
    return { bucket, previous, changed: cleared };
  }

  function save(input = {}) {
    const nextText = input.text !== undefined ? String(input.text).trim() : text;
    if (nextText.length > MAX_TEXT_LENGTH) {
      throw new AutoReplyError(`自动回复内容不能超过 ${MAX_TEXT_LENGTH} 个字`, "TEXT_TOO_LONG");
    }
    const nextEnabled = input.enabled !== undefined ? parseBool(input.enabled) : enabled;
    if (nextEnabled && !nextText) {
      throw new AutoReplyError("开启自动回复前要先填回复内容", "TEXT_REQUIRED");
    }
    if (input.trigger !== undefined && !TRIGGER_CODES.includes(String(input.trigger).trim().toLowerCase())) {
      throw new AutoReplyError("自动回复触发条件不正确", "INVALID_TRIGGER");
    }
    if (input.cooldownMinutes !== undefined) {
      const minutes = Number(input.cooldownMinutes);
      if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_COOLDOWN_MINUTES) {
        throw new AutoReplyError(`冷却时间要在 0 到 ${MAX_COOLDOWN_MINUTES} 分钟之间`, "INVALID_COOLDOWN");
      }
    }

    enabled = nextEnabled;
    text = nextText;
    if (input.trigger !== undefined) trigger = normalizeTrigger(input.trigger);
    if (input.cooldownMinutes !== undefined) cooldownMinutes = normalizeCooldown(input.cooldownMinutes);
    if (input.followPresence !== undefined) {
      followPresence = parseBool(input.followPresence);
      setSetting(db, "auto_reply_follow_presence", followPresence ? "1" : "0");
    }

    setSetting(db, "auto_reply_enabled", enabled ? "1" : "0");
    setSetting(db, "auto_reply_text", text);
    setSetting(db, "auto_reply_trigger", trigger);
    setSetting(db, "auto_reply_cooldown_minutes", String(cooldownMinutes));
    logger?.info(`自动回复配置已更新：${enabled ? "开启" : "关闭"} / ${trigger} / ${cooldownMinutes} 分钟`);
    return status();
  }

  // 在线 = 开着收件箱（SSE 连着）而且没把自己设成「暂停接待」的客服/管理员
  function onlineStaffCount() {
    const users = broadcaster?.onlineUsers?.() || [];
    const ids = users
      .filter(user => ["super_admin", "admin", "agent"].includes(user?.role))
      .map(user => Number(user.id))
      .filter(id => Number.isFinite(id) && id > 0);
    if (!ids.length) return 0;
    const placeholders = ids.map(() => "?").join(", ");
    const row = db.prepare(
      `SELECT COUNT(*) AS c FROM users
       WHERE id IN (${placeholders}) AND active = 1 AND accepting = 1`
    ).get(...ids);
    return Number(row?.c || 0);
  }

  function isStale(message) {
    if (message?.meta?.history) return true;
    const at = Date.parse(message?.createdAt);
    return Number.isFinite(at) && Date.now() - at > freshMs;
  }

  function renderText(conversation) {
    const name = String(conversation?.title || "").trim();
    return text.replace(/\{name\}/g, name || "您好");
  }

  function handleInbound(event = {}) {
    try {
      const { conversation, message, isEdited } = event;
      const skip = reason => ({ status: "skipped", reason });
      if (!text) return skip("没有设置回复内容");
      const resolved = resolve();
      if (!resolved.active) return skip(resolved.reason);
      if (!conversation?.id || !message?.id) return skip("缺少会话或消息");
      if (message.direction !== "in" || isEdited) return skip("不是客户新消息");
      if (isStale(message)) return skip("历史补录消息，不自动回复");
      if (conversation.chat_type && conversation.chat_type !== "private") return skip("群聊不自动回复");
      if (conversation.status === "closed") return skip("会话已关闭");
      if (ai?.handles?.(conversation)) return skip("AI 正在接管这个会话");
      // 员工手动开的就照发；跟随在线状态时这里兜一层（在线人数刚变、还没重算的瞬间）
      if (resolved.source !== "staff" && trigger === "offline" && resolved.online > 0) return skip("有客服在线");
      if (trigger === "after_hours" && !isAfterHours(workHours())) return skip("当前是工作时间");
      const lastAt = Date.parse(String(conversation.auto_replied_at || ""));
      if (Number.isFinite(lastAt) && Date.now() - lastAt < cooldownMinutes * 60 * 1000) {
        return skip(`冷却中（${cooldownMinutes} 分钟内只回一次）`);
      }
      return send(conversation, message).catch(error => {
        logger?.warn(`自动回复发送失败（会话 ${conversation.id}）`, error.message);
        return { status: "error", reason: error.message };
      });
    } catch (error) {
      logger?.warn("自动回复处理失败", error.message);
      return { status: "error", reason: error.message };
    }
  }

  async function send(conversation, message) {
    const latest = getConversationById(db, conversation.id) || conversation;
    // 冷却标记先落库，发送失败也认，避免同一条消息触发两次
    db.prepare("UPDATE conversations SET auto_replied_at = ? WHERE id = ?").run(nowIso(), latest.id);
    const hadFirstResponse = Boolean(latest.first_response_at);
    const body = renderText(latest);
    const result = await sendReply(latest, body, systemUser, {
      meta: { autoReply: true, trigger, sourceMessageId: message.id }
    });
    // 自动回复不算客服首响，否则「平均首响」会被机器刷成 1 秒；
    // 「最后一条」仍按客户消息算，会话留在「未回复」里，客服回来才看得到
    db.prepare(
      `UPDATE conversations
       SET first_response_at = CASE WHEN ? = 1 THEN first_response_at ELSE NULL END,
           last_message_direction = 'in'
       WHERE id = ?`
    ).run(hadFirstResponse ? 1 : 0, latest.id);
    logger?.info(`自动回复已发送（会话 ${latest.id}，${trigger}）：${body.slice(0, 40)}`);
    return { status: "sent", message: result?.message || null };
  }

  return {
    status,
    save,
    resolve,
    setStaffSwitch,
    handlePresenceChange,
    handleInbound,
    onlineStaffCount,
    isStale,
    renderText,
    TRIGGERS
  };
}

module.exports = {
  AutoReplyError,
  DEFAULT_TEXT,
  DEFAULT_COOLDOWN_MINUTES,
  MAX_TEXT_LENGTH,
  TRIGGERS,
  STAFF_SWITCH_STATES,
  createAutoReplyService,
  normalizeTrigger
};
