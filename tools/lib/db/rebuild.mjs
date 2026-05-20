// Reconstruct the derived tables (videos, summaries, digests, digest_videos,
// summaries_fts) from data/summaries/*.md + data/digests/*.md. This is the
// contract that keeps the DB non-load-bearing for human-readable content: if
// those derived rows go bad, `npm run db -- rebuild` puts them back.
//
// Channels are PRIMARY state — they aren't derivable from markdown (a
// channel can exist with no summaries yet). The channels table is left
// untouched by rebuild; it's owned by store.mjs's CRUD path. Lost channels
// must be re-added through the admin UI or restored from a seed file.
//
// Idempotent. Runs migrate() first so a fresh repo "just works."

import { readFile, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { paths } from "../paths.mjs";
import { parseSummaryFile } from "../digest.mjs";
import { openDb } from "./connection.mjs";
import { migrate } from "./migrate.mjs";

const YOUTUBE_ID_RE = /youtube\.com\/watch\?v=([A-Za-z0-9_-]{6,})/g;

export async function rebuild({ dbFile = paths.db } = {}) {
  const db = await openDb(dbFile);
  await migrate({ db });

  // Clear derived tables in dependency order. Channels stay — they're
  // primary state, not derived from markdown.
  db.exec(`
    DELETE FROM digest_videos;
    DELETE FROM digests;
    DELETE FROM summaries_fts;
    DELETE FROM summaries;
    DELETE FROM videos;
  `);

  // Synthetic-channel insert: if a summary references a channel that's not
  // in the channels table (e.g. removed since the summary was written),
  // we insert a placeholder so the FK holds. Channels added this way are
  // marked inactive and the user can clean them up via the admin UI.
  const insertSyntheticChannel = db.prepare(
    `INSERT OR IGNORE INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
     VALUES (?, NULL, ?, NULL, 0, ?, ?)`,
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

  const warnings = [];

  // All async I/O happens up front; the DB writes run in one synchronous
  // transaction (better-sqlite3 disallows async transaction bodies).
  const summaryRecords = await readSummaryRecords(warnings);
  const digestRecords = await readDigestRecords(warnings);

  const work = db.transaction(() => {
    // Summaries (and their backing videos). Channels are NOT touched here —
    // they're primary state owned by store.mjs.
    for (const rec of summaryRecords) {
      const { fm, body, path } = rec;

      // If the channel isn't currently known (e.g. it was removed since the
      // summary was written, or this is a fresh DB with summaries but no
      // channels.json), insert a synthetic inactive row so the FK holds.
      if (!channelExists.get(fm.channelId)) {
        const now = new Date().toISOString();
        insertSyntheticChannel.run(fm.channelId, fm.channel ?? null, now, now);
        warnings.push(`channel ${fm.channelId} (from ${rec.fname}) not in channels table; inserted synthetic (inactive)`);
      }

      insertVideo.run(
        fm.videoId,
        fm.channelId,
        fm.title ?? null,
        fm.url ?? `https://www.youtube.com/watch?v=${fm.videoId}`,
        fm.publishedAt ?? null,
        null,                          // fetched_at — re-populated by live pipeline writes
        rec.transcriptPath,            // populated upstream by readSummaryRecords if file exists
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
    const transcriptPath = resolve(paths.transcripts, `${fm.videoId}.json`);
    const hasTranscript = await fileExists(transcriptPath);
    records.push({
      fname,
      path,
      fm,
      body: body.trim(),
      transcriptPath: hasTranscript ? transcriptPath : null,
    });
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

async function fileExists(path) {
  try { await stat(path); return true; } catch { return false; }
}
