const config = require("../src/config");
const { openDatabase } = require("../src/db");
const { nowIso } = require("../src/util");

// 把某个人的快捷回复复制给其他人当模板。默认跳过同名条目，可重复执行；
// 加 --overwrite 就是真镜像：同名条目改成来源的正文/分类/图片，并和来源同序。
const args = process.argv.slice(2);
const flag = name => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : null;
};

const from = flag("from");
const only = flag("user");
const dryRun = args.includes("--dry-run");
const overwrite = args.includes("--overwrite");
const includeInactive = args.includes("--include-inactive");
const prune = args.includes("--prune");

if (!from) {
  console.error("用法：npm run canned:template -- --from <来源用户名> [--user <目标用户名>] [--all-roles] [--include-inactive] [--overwrite] [--prune] [--dry-run]");
  process.exit(1);
}

const db = openDatabase(config.dbPath);
const source = db.prepare("SELECT id, username, display_name FROM users WHERE username = ?").get(from);
if (!source) {
  console.error(`来源用户不存在：${from}`);
  db.close();
  process.exit(1);
}

const templates = db.prepare(
  "SELECT id, title, content, category, asset_id FROM canned_replies WHERE created_by = ? ORDER BY sort_order ASC, id ASC"
).all(source.id);

if (!templates.length) {
  console.error(`${from} 没有快捷回复可复制`);
  db.close();
  process.exit(1);
}

// 统计员（viewer）不能发消息，默认不给；--all-roles 可以连他们一起发。
const roles = args.includes("--all-roles") ? "" : " AND role <> 'viewer'";
const targets = only
  ? db.prepare("SELECT id, username, display_name FROM users WHERE username = ?").all(only)
  : db.prepare(`SELECT id, username, display_name FROM users WHERE id <> ?${includeInactive ? "" : " AND active = 1"}${roles} ORDER BY id`).all(source.id);

const now = nowIso();
const insert = db.prepare(
  `INSERT INTO canned_replies (title, content, category, asset_id, created_by, sort_order, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);
const nextOrderOf = db.prepare(
  "SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM canned_replies WHERE created_by = ?"
);
const findTitle = db.prepare("SELECT id, content, category, asset_id, sort_order FROM canned_replies WHERE created_by = ? AND title = ?");
const deleteRow = db.prepare("DELETE FROM canned_replies WHERE id = ?");
const updateRow = db.prepare(
  "UPDATE canned_replies SET content = ?, category = ?, asset_id = ?, sort_order = ?, updated_at = ? WHERE id = ?"
);

console.log(`${source.display_name}（${from}）的 ${templates.length} 条快捷回复 → ${targets.length} 个账号${dryRun ? "（演练，不写库）" : ""}`);

let copied = 0;
let skipped = 0;
db.exec("BEGIN IMMEDIATE;");
try {
  for (const user of targets) {
    let order = nextOrderOf.get(user.id).n;
    let added = 0;
    let changed = 0;
    for (const [index, template] of templates.entries()) {
      const existing = findTitle.get(user.id, template.title);
      if (!existing) {
        if (!dryRun) {
          insert.run(template.title, template.content, template.category, template.asset_id, user.id, overwrite ? index + 1 : order, now, now);
        }
        order += 1;
        added += 1;
        copied += 1;
        continue;
      }
      if (!overwrite) {
        skipped += 1;
        continue;
      }
      const sameText = existing.content === template.content
        && (existing.category || null) === (template.category || null)
        && (existing.asset_id || null) === (template.asset_id || null);
      if (sameText && existing.sort_order === index + 1) {
        skipped += 1;
        continue;
      }
      if (!dryRun) {
        updateRow.run(template.content, template.category, template.asset_id, index + 1, now, existing.id);
      }
      changed += 1;
    }
    const extraRows = db.prepare("SELECT id, title FROM canned_replies WHERE created_by = ? AND title NOT IN (" + templates.map(() => "?").join(",") + ")")
      .all(user.id, ...templates.map(template => template.title));
    if (prune && !dryRun) for (const row of extraRows) deleteRow.run(row.id);
    const extraNote = extraRows.length ? `，多出 ${extraRows.length} 条${prune ? "已删" : "没动"}（${extraRows.map(row => row.title).join("、")}）` : "";
    console.log(`  ${user.display_name}（${user.username}）：新增 ${added} 条，更新 ${changed} 条${extraNote}`);
  }
  db.exec(dryRun ? "ROLLBACK;" : "COMMIT;");
} catch (error) {
  db.exec("ROLLBACK;");
  throw error;
}

db.close();
console.log(`完成：新增 ${copied} 条，跳过 ${skipped} 条${overwrite ? "，已把同名条目改成来源的正文/顺序" : ""}。`);
