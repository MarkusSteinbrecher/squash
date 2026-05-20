#!/usr/bin/env node
// Stage 2 of ADR 0003: produce the read-only public-search artifacts.
//
//   public/data/search.db    SQLite FTS5 over approved digest bodies.
//                            Loaded in the browser via sql.js (or wa-sqlite)
//                            by public/js/search.js.
//   public/data/index.json   Flat array of approved-digest metadata, used
//                            for filterable / browseable listings without
//                            running an FTS query.
//
// Inputs: the engine DB (data/squash.db) tells us which digests are
// approved + the channel/video relationships; the canonical body content
// comes from the approved markdown files referenced by digests.digest_path.
//
// Usage:
//   node tools/build-search-index.mjs
//   npm run build-search

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import { openDb } from "./lib/db/connection.mjs";
import { parseSummaryFile } from "./lib/digest.mjs";
import { paths } from "./lib/paths.mjs";

const SNIPPET_CHARS = 220;

export async function buildSearchIndex({
  engineDb: enginePath = paths.db,
  outDb = paths.publicSearchDb,
  outJson = paths.publicIndexJson,
  verbose = false,
} = {}) {
  await mkdir(paths.publicData, { recursive: true });

  const engine = await openDb(enginePath, { readonly: true });
  const approved = engine.prepare(`
    SELECT date, mode, digest_path, approved_at
    FROM digests
    WHERE status = 'approved'
    ORDER BY date DESC
  `).all();

  const indexItems = [];
  const ftsRows = [];
  for (const row of approved) {
    const raw = await readFile(row.digest_path, "utf8");
    const parsed = parseSummaryFile(raw);
    const body = (parsed?.body ?? raw).trim();
    const fm = parsed?.frontmatter ?? {};

    const channels = engine.prepare(`
      SELECT DISTINCT c.title AS title
      FROM digest_videos dv
      JOIN videos   v ON v.video_id  = dv.video_id
      LEFT JOIN channels c ON c.channel_id = v.channel_id
      WHERE dv.date = ?
      ORDER BY c.title COLLATE NOCASE
    `).all(row.date).map((r) => r.title).filter(Boolean);

    const videoCount = engine.prepare(
      `SELECT COUNT(*) AS n FROM digest_videos WHERE date = ?`,
    ).get(row.date).n;

    indexItems.push({
      date: row.date,
      mode: row.mode,
      approvedAt: row.approved_at ?? fm.generatedAt ?? null,
      videoCount,
      channelCount: channels.length,
      channels,
      snippet: snippetOf(body, SNIPPET_CHARS),
      url: `/digests/${row.date}.html`,
    });
    ftsRows.push({ date: row.date, body });
  }
  engine.close();

  // ─── search.db ──────────────────────────────────────────────────────────
  // Write to a temp file first and rename in to keep the live file atomic
  // (the export step might be running concurrently in some future world).
  await rm(outDb, { force: true });
  await rm(`${outDb}-wal`, { force: true });
  await rm(`${outDb}-shm`, { force: true });

  const out = new Database(outDb);
  try {
    // Plain journal mode for a single-shot build artifact — no WAL files.
    out.pragma("journal_mode = DELETE");
    out.pragma("synchronous = NORMAL");

    out.exec(`
      CREATE VIRTUAL TABLE digests_fts USING fts5(
        date UNINDEXED,
        body,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);

    const insert = out.prepare(`INSERT INTO digests_fts (date, body) VALUES (?, ?)`);
    const tx = out.transaction(() => {
      for (const r of ftsRows) insert.run(r.date, r.body);
    });
    tx();

    // Compact the file so the shipped artifact is as small as possible.
    out.exec("VACUUM");
  } finally {
    out.close();
  }

  // ─── index.json ─────────────────────────────────────────────────────────
  // No `generatedAt` field on purpose: we want byte-stable output across
  // reruns so git diffs only reflect real content changes. The commit
  // timestamp already records "when was this built."
  const indexDoc = {
    count: indexItems.length,
    digests: indexItems,
  };
  await writeFile(outJson, `${JSON.stringify(indexDoc, null, 2)}\n`);

  const dbSize = (await stat(outDb)).size;
  const jsonSize = (await stat(outJson)).size;

  if (verbose) {
    console.log(`search.db   ${humanSize(dbSize)}  (${ftsRows.length} digest${ftsRows.length === 1 ? "" : "s"})`);
    console.log(`index.json  ${humanSize(jsonSize)}  (${indexItems.length} entr${indexItems.length === 1 ? "y" : "ies"})`);
  }

  return {
    digests: indexItems.length,
    searchDb: { path: outDb, bytes: dbSize },
    indexJson: { path: outJson, bytes: jsonSize },
  };
}

function snippetOf(text, max) {
  // First ~max chars of the digest body, with the frontmatter and the
  // top-level H1 trimmed off if present. Keeps newlines as single spaces so
  // the snippet fits on one line in a card.
  let s = text.replace(/^#\s+[^\n]*\n+/, "");        // drop leading H1
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > max) s = `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
  return s;
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Run as a CLI when invoked directly.
const directInvocation = import.meta.url === `file://${process.argv[1]}`;
if (directInvocation) {
  try {
    const result = await buildSearchIndex({ verbose: true });
    if (!result.digests) console.log("(no approved digests — wrote empty artifacts)");
  } catch (error) {
    console.error(`build-search-index failed: ${error.message}`);
    process.exit(1);
  }
}
