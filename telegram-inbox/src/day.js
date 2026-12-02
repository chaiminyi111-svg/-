const DAY_MS = 86400000;
const TZ_OFFSET_MINUTES = 480;

function startHour(value) {
  const hour = Number.parseInt(value, 10);
  return Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : 12;
}

function shiftMinutes(dayStartHour) {
  return TZ_OFFSET_MINUTES - startHour(dayStartHour) * 60;
}

function shiftMs(date, dayStartHour) {
  return date.getTime() + shiftMinutes(dayStartHour) * 60000;
}

function dayKey(date, dayStartHour = 12) {
  return new Date(shiftMs(date, dayStartHour)).toISOString().slice(0, 10);
}

function rangeStart(days, now = new Date(), dayStartHour = 12) {
  const count = Math.max(Number.parseInt(days, 10) || 1, 1);
  const currentKey = dayKey(now, dayStartHour);
  const shiftedStart = Date.parse(`${currentKey}T00:00:00.000Z`) - (count - 1) * DAY_MS;
  return new Date(shiftedStart - shiftMinutes(dayStartHour) * 60000);
}

function sqlDay(column, dayStartHour = 12) {
  const minutes = shiftMinutes(dayStartHour);
  const modifier = minutes >= 0 ? `+${minutes} minutes` : `${minutes} minutes`;
  return `substr(datetime(${column}, '${modifier}'), 1, 10)`;
}

module.exports = {
  dayKey,
  rangeStart,
  sqlDay,
  shiftMinutes,
  startHour
};
