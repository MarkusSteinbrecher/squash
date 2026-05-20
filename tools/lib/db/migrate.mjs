// Forward-only, numbered SQL migrations. Each migration is one .sql file in
// tools/lib/db/migrations/, named `NNNN-slug.sql`. Applied versions are
// tracked in a `schema_migrations` table; rerunning is a no-op for already-
// applied versions. No ORM, no rollback — to revert, write a forward
// migration that undoes it.

import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { paths } from "../paths.mjs";
import { openDb } from "./connection.mjs";

const MIGRATION_FILE = /^(\d{4})-([a-z0-9-]+)\.sql$/;

export async function migrate({ dir = paths.migrations, db: existingDb } = {}) {
  const db = existingDb ?? (await openDb());
  ensureMigrationsTable(db);

  const available = await loadMigrations(dir);
  const applied = new Set(
    db.prepare("SELECT version FROM schema_migrations").all().map((r) => r.version),
  );

  const pending = available.filter((m) => !applied.has(m.version));
  const results = [];
  for (const migration of pending) {
    const start = Date.now();
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      ).run(migration.version, migration.name, new Date().toISOString());
    });
    apply();
    results.push({ ...migration, durationMs: Date.now() - start });
  }

  if (!existingDb) db.close();
  return { applied: results, alreadyApplied: applied.size, total: available.length };
}

export async function status({ dir = paths.migrations, db: existingDb } = {}) {
  const db = existingDb ?? (await openDb()); // need write to create the migrations table if absent
  ensureMigrationsTable(db);
  const available = await loadMigrations(dir);
  const applied = new Map(
    db.prepare("SELECT version, name, applied_at FROM schema_migrations").all().map((r) => [r.version, r]),
  );
  const rows = available.map((m) => ({
    version: m.version,
    name: m.name,
    applied: applied.has(m.version),
    appliedAt: applied.get(m.version)?.applied_at ?? null,
  }));
  if (!existingDb) db.close();
  return rows;
}

function ensureMigrationsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

async function loadMigrations(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const migrations = [];
  for (const name of entries) {
    const match = name.match(MIGRATION_FILE);
    if (!match) continue;
    const [, version, slug] = match;
    const sql = await readFile(resolve(dir, name), "utf8");
    migrations.push({ version, name: slug, file: name, sql });
  }
  migrations.sort((a, b) => a.version.localeCompare(b.version));
  return migrations;
}
