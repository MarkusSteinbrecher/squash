// Reconstruct data/squash.db from the markdown sources + small JSON state
// files. This is the contract that lets the DB stay non-load-bearing: if
// squash.db is deleted or corrupted, `npm run db -- rebuild` produces an
// equivalent one from data/channels.json, data/processed.json,
// data/summaries/*.md, and data/digests/*.md.
//
// Idempotent: drops all rows (not the schema) and re-inserts. Runs migrate()
// first so a fresh repo "just works."

import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { paths } from "../paths.mjs";
import { loadChannels, loadProcessed } from "../store.mjs";
import { parseSummaryFile } from "../digest.mjs";
import { openDb } from "./connection.mjs";
import { migrate } from "./migrate.mjs";

const YOUTUBE_ID_RE = /youtube\.com\/watch\?v=([A-Za-z0-9_-]{6,})/g;

export async function rebuild({ dbFile = paths.db } = {}) {
  const db = await openDb(dbFile);
  await migrate({ db });

  // Clear in dependency order. We DELETE rather than DROP so the schema
  // (and any future indexes) stay intact across rebuilds.
  db.exec(`
    DELETE FROM digest_videos;
    DELETE FROM digests;
    DELETE FROM summaries_fts;
    DELETE FROM summaries;
    DELETE FROM videos;
    DELETE FROM channels;
  `);

  const insertChannel = db.prepare(
    `INSERT INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const channelExists = db.prepare(`SELECT 1 AS hit FROM channels WHERE channel_id = ?`);
  const insertVideo = db.prepare(
    `INSERT INTO videos (video_id, channel_id, title, url, published_at, fetched_at, transcript_path)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSummary = db.prepare(
    `INSERT INTO summaries (video_id, summary_path, body, model, is_news, summarized_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertFts = db.prepare(
    `INSERT INTO summaries_fts (body, title, channel_title, video_id)
     VALUES (?, ?, ?, ?)`,
  );
  const insertDigest = db.prepare(
    `INSERT INTO digests (date, status, mode, approved_at, digest_path) VALUES (?, ?, ?, ?, ?)`,
  );
  const insertDigestVideo = db.prepare(
    `INSERT OR IGNORE INTO digest_videos (date, video_id) VALUES (?, ?)`,
  );
  const findDigest = db.prepare(`SELECT status FROM digests WHERE date = ?`);
  const deleteDigest = db.prepare(`DELETE FROM digests WHERE date = ?`);
  const deleteDigestVideos = db.prepare(`DELETE FROM digest_videos WHERE date = ?`);

  const channelsState = await loadChannels();
  const processed = await loadProcessed();

  const warnings = [];

  // All async I/O happens up front; the DB writes run in one synchronous
  // transaction (better-sqlite3 disallows async transaction bodies).
  const summaryRecords = await readSummaryRecords(warnings);
  const digestRecords = await readDigestRecords(warnings);

  const work = db.transaction(() => {
    // 1. Channels
    for (const c of channelsState.channels ?? []) {
      insertChannel.run(
        c.channelId,
        c.handle ?? null,
        c.title ?? null,
        c.url ?? null,
        c.active !== false ? 1 : 0,
        c.addedAt ?? new Date().toISOString(),
        c.updatedAt ?? new Date().toISOString(),
      );
    }

    // 2. Summaries (and their backing videos)
    for (const rec of summaryRecords) {
      const { fm, body, path } = rec;

      // If the channel isn't in channels.json (e.g. a stale summary from a
      // channel since removed), insert a synthetic inactive row so the FK
      // holds. The rebuild's job is to round-trip the markdown faithfully.
      if (!channelExists.get(fm.channelId)) {
        const now = new Date().toISOString();
        insertChannel.run(fm.channelId, null, fm.channel ?? null, null, 0, now, now);
        warnings.push(`channel ${fm.channelId} (from ${rec.fname}) not in channels.json; inserted as inactive`);
      }

      const proc = processed.videos?.[fm.videoId] ?? {};
      const transcriptPath = proc.transcriptOk
        ? resolve(paths.transcripts, `${fm.videoId}.json`)
        : null;

      insertVideo.run(
        fm.videoId,
        fm.channelId,
        fm.title ?? null,
        fm.url ?? `https://www.youtube.com/watch?v=${fm.videoId}`,
        fm.publishedAt ?? null,
        proc.transcriptFetchedAt ?? null,
        transcriptPath,
      );

      insertSummary.run(
        fm.videoId,
        path,
        body,
        fm.model ?? null,
        detectIsNews(body),
        fm.summarizedAt ?? null,
      );
      insertFts.run(body, fm.title ?? "", fm.channel ?? "", fm.videoId);
    }

    // 3. Digests
    const knownVideoIds = new Set(
      db.prepare(`SELECT video_id FROM videos`).all().map((r) => r.video_id),
    );

    for (const rec of digestRecords) {
      const { date, status, fm, body, path, fname } = rec;

      // Both <date>.md and <date>.draft.md may exist; approved wins.
      const existing = findDigest.get(date);
      if (existing && existing.status === "approved" && status === "draft") continue;
      if (existing) {
        deleteDigestVideos.run(date);
        deleteDigest.run(date);
      }

      insertDigest.run(date, status, fm.mode ?? "by-channel", null, path);

      const seen = new Set();
      for (const m of body.matchAll(YOUTUBE_ID_RE)) {
        const vid = m[1];
        if (seen.has(vid)) continue;
        seen.add(vid);
        if (knownVideoIds.has(vid)) insertDigestVideo.run(date, vid);
        else warnings.push(`digests/${fname}: video ${vid} referenced but not in videos table`);
      }
    }
  });

  work();

  const counts = {
    channels: db.prepare(`SELECT COUNT(*) AS n FROM channels`).get().n,
    videos: db.prepare(`SELECT COUNT(*) AS n FROM videos`).get().n,
    summaries: db.prepare(`SELECT COUNT(*) AS n FROM summaries`).get().n,
    digests: {
      approved: db.prepare(`SELECT COUNT(*) AS n FROM digests WHERE status = 'approved'`).get().n,
      draft: db.prepare(`SELECT COUNT(*) AS n FROM digests WHERE status = 'draft'`).get().n,
    },
    digestVideos: db.prepare(`SELECT COUNT(*) AS n FROM digest_videos`).get().n,
    ftsRows: db.prepare(`SELECT COUNT(*) AS n FROM summaries_fts`).get().n,
  };

  db.close();
  return { counts, warnings };
}

function detectIsNews(body) {
  // The summarizer prefixes filler with "Not news:" — accept bullet
  // (`- Not news`) or plain-line (`Not news`) forms. Matches editorial.mjs.
  const firstLine = body.split("\n").find((l) => l.trim().length > 0) ?? "";
  return /^\s*[-*]?\s*Not news\b/i.test(firstLine) ? 0 : 1;
}

async function readSummaryRecords(warnings) {
  const entries = await readDirSafe(paths.summaries);
  const records = [];
  for (const fname of entries) {
    if (!fname.endsWith(".md")) continue;
    const path = resolve(paths.summaries, fname);
    const raw = await readFile(path, "utf8");
    const parsed = parseSummaryFile(raw);
    if (!parsed) {
      warnings.push(`summaries/${fname}: missing frontmatter`);
      continue;
    }
    const { frontmatter: fm, body } = parsed;
    if (!fm.videoId || !fm.channelId) {
      warnings.push(`summaries/${fname}: missing videoId or channelId`);
      continue;
    }
    records.push({ fname, path, fm, body: body.trim() });
  }
  return records;
}

async function readDigestRecords(warnings) {
  const entries = await readDirSafe(paths.digests);
  const records = [];
  for (const fname of entries) {
    const match = fname.match(/^(\d{4}-\d{2}-\d{2})(\.draft)?\.md$/);
    if (!match) continue;
    const [, date, draftMarker] = match;
    const path = resolve(paths.digests, fname);
    const raw = await readFile(path, "utf8");
    const parsed = parseSummaryFile(raw);
    if (!parsed) {
      warnings.push(`digests/${fname}: missing frontmatter`);
      continue;
    }
    records.push({
      fname,
      path,
      date,
      status: draftMarker ? "draft" : "approved",
      fm: parsed.frontmatter,
      body: parsed.body,
    });
  }
  // Process approved before draft for any same-date pair (approved wins).
  records.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.status === "approved" ? -1 : 1;
  });
  return records;
}

async function readDirSafe(dir) {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}
