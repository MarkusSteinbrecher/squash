// SQLite connection helper. One canonical place that opens the DB with the
// pragmas we always want. Callers do `const db = openDb()` and forget about
// the rest. better-sqlite3 is synchronous on purpose — matches the engine's
// straight-line CLI style and keeps the call sites readable.

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { paths } from "../paths.mjs";

export async function openDb(file = paths.db, { readonly = false } = {}) {
  await mkdir(dirname(file), { recursive: true });
  const db = new Database(file, { readonly });
  if (!readonly) {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("temp_store = MEMORY");
  } else {
    db.pragma("query_only = ON");
  }
  return db;
}
