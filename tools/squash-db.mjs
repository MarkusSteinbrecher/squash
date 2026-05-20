#!/usr/bin/env node
// CLI for the local SQLite engine DB. Three subcommands:
//
//   migrate   apply any pending migrations in tools/lib/db/migrations/
//   rebuild   drop all rows and reconstruct squash.db from data/*.md sources
//   status    show migration state + table row counts
//
// Usage:
//   node tools/squash-db.mjs migrate
//   node tools/squash-db.mjs rebuild
//   node tools/squash-db.mjs status

import { openDb } from "./lib/db/connection.mjs";
import { migrate, status as migrationStatus } from "./lib/db/migrate.mjs";
import { rebuild } from "./lib/db/rebuild.mjs";

const [subcommand, ...rest] = process.argv.slice(2);

try {
  switch (subcommand) {
    case "migrate":  await cmdMigrate();  break;
    case "rebuild":  await cmdRebuild();  break;
    case "status":   await cmdStatus();   break;
    case "-h": case "--help": case undefined:
      printHelp();
      process.exit(subcommand ? 0 : 1);
      break;
    default:
      console.error(`squash-db: unknown subcommand "${subcommand}"`);
      printHelp();
      process.exit(1);
  }
} catch (error) {
  console.error(`squash-db failed: ${error.message}`);
  process.exit(1);
}

async function cmdMigrate() {
  const result = await migrate();
  if (!result.applied.length) {
    console.log(`up to date (${result.alreadyApplied}/${result.total} migrations applied).`);
    return;
  }
  for (const m of result.applied) {
    console.log(`applied ${m.version} ${m.name} (${m.durationMs}ms)`);
  }
}

async function cmdRebuild() {
  console.log("rebuilding squash.db from data/ ...");
  const { counts, warnings } = await rebuild();
  for (const w of warnings) console.warn(`  warn: ${w}`);
  console.log(
    `  channels=${counts.channels}  videos=${counts.videos}  summaries=${counts.summaries}` +
    `  digests(approved/draft)=${counts.digests.approved}/${counts.digests.draft}` +
    `  digest_videos=${counts.digestVideos}  fts_rows=${counts.ftsRows}`,
  );
}

async function cmdStatus() {
  const migrations = await migrationStatus();
  console.log("migrations:");
  if (!migrations.length) {
    console.log("  (none)");
  } else {
    for (const m of migrations) {
      const mark = m.applied ? "✓" : "·";
      console.log(`  ${mark} ${m.version} ${m.name}${m.appliedAt ? `  (${m.appliedAt})` : ""}`);
    }
  }

  const db = await openDb();
  const tables = ["channels", "videos", "summaries", "digests", "digest_videos", "summaries_fts"];
  console.log("\nrow counts:");
  for (const t of tables) {
    try {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get();
      console.log(`  ${t.padEnd(16)} ${n}`);
    } catch (error) {
      console.log(`  ${t.padEnd(16)} (table missing — run migrate)`);
    }
  }
  db.close();
}

function printHelp() {
  console.log("Usage: node tools/squash-db.mjs <migrate|rebuild|status>");
  console.log("");
  console.log("  migrate   apply any pending SQL migrations");
  console.log("  rebuild   drop all rows and reconstruct squash.db from data/*.md");
  console.log("  status    show migration state + table row counts");
}
