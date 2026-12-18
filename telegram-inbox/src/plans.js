const { nowIso } = require("./util");

// 套餐档位：客服席位（含管理员本人 1 席）+ 5 个统计员
const PLAN_TIERS = [5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];
const PLAN_VIEWER_SEATS = 5;
const DEFAULT_PLAN_MONTHS = 1;

function normalizeTier(value) {
  if (value === null || value === undefined || value === "") return null;
  const tier = Number(value);
  return PLAN_TIERS.includes(tier) ? tier : null;
}

// 自然月相加，遇到月底自动取当月最后一天（1/31 + 1 月 = 2/28）
function addMonths(fromIso, months) {
  const date = new Date(fromIso);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString();
}

function describePlan(row, now = nowIso()) {
  const tier = normalizeTier(row?.plan_tier);
  const expiresAt = row?.plan_expires_at || null;
  const expired = Boolean(expiresAt) && expiresAt <= now;
  const daysLeft = expiresAt
    ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - new Date(now).getTime()) / 86400000))
    : null;
  return {
    tier,
    seats: tier,
    agentLimit: tier ? Math.max(tier - 1, 0) : null,
    viewerLimit: tier ? PLAN_VIEWER_SEATS : null,
    expiresAt,
    daysLeft,
    expired,
    active: Boolean(tier) && !expired
  };
}

function getGroupPlan(db, groupId) {
  if (!groupId) return describePlan(null);
  const row = db.prepare("SELECT plan_tier, plan_expires_at FROM groups WHERE id = ?").get(groupId);
  return describePlan(row);
}

// 未开通套餐的分组沿用环境变量里的旧上限
function agentLimitFor(db, groupId, fallback) {
  const plan = getGroupPlan(db, groupId);
  return plan.tier ? plan.agentLimit : fallback;
}

function viewerLimitFor(db, groupId) {
  const plan = getGroupPlan(db, groupId);
  return plan.tier ? plan.viewerLimit : Infinity;
}

module.exports = {
  PLAN_TIERS,
  PLAN_VIEWER_SEATS,
  DEFAULT_PLAN_MONTHS,
  normalizeTier,
  addMonths,
  describePlan,
  getGroupPlan,
  agentLimitFor,
  viewerLimitFor
};
