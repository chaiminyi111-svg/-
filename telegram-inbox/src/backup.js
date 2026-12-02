const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function backupStamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

function runBackup({ dbPath, backupDir, keepDays = 14, now = new Date() }) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`数据库不存在：${dbPath}`);
  }
  fs.mkdirSync(backupDir, { recursive: true });

  const target = path.join(backupDir, `inbox-${backupStamp(now)}.db`);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    db.close();
  }
  fs.copyFileSync(dbPath, target);

  const cutoff = now.getTime() - Math.max(keepDays, 1) * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const name of fs.readdirSync(backupDir)) {
    if (!name.startsWith("inbox-") || !name.endsWith(".db")) continue;
    const file = path.join(backupDir, name);
    if (fs.statSync(file).mtimeMs < cutoff) {
      fs.rmSync(file, { force: true });
      removed.push(name);
    }
  }

  return {
    target,
    size: fs.statSync(target).size,
    keepDays: Math.max(keepDays, 1),
    removed
  };
}

module.exports = { runBackup, backupStamp };
