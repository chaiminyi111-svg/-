function versionParts(value) {
  return String(value || "")
    .trim()
    .replace(/^v/i, "")
    .split(".")
    .map(part => Number.parseInt(part, 10) || 0);
}

function isNewerVersion(candidate, current) {
  const left = versionParts(candidate);
  const right = versionParts(current);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index] || 0;
    const b = right[index] || 0;
    if (a !== b) return a > b;
  }
  return false;
}

function resolveUpdateUrl(meta, origin) {
  const raw = String(meta?.url || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw, origin).toString();
  } catch {
    return "";
  }
}

module.exports = { isNewerVersion, resolveUpdateUrl };
