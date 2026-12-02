const { runBackup } = require("../src/backup");
const config = require("../src/config");

const keepDays = Math.max(Number.parseInt(process.env.BACKUP_KEEP_DAYS || "14", 10) || 14, 1);

try {
  const result = runBackup({
    dbPath: config.dbPath,
    backupDir: config.backupDir,
    keepDays
  });
  console.log(`备份完成：${result.target}`);
  console.log(`保留最近 ${result.keepDays} 天的备份，目录：${config.backupDir}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
