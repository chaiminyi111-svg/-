function isReloadShortcut(input) {
  if (!input || input.type !== "keyDown") return "";
  const key = String(input.key || "");
  const withCtrl = Boolean(input.control || input.meta);
  const matched = key === "F5" || (withCtrl && key.toLowerCase() === "r");
  if (!matched) return "";
  return input.shift ? "force" : "reload";
}

module.exports = { isReloadShortcut };
