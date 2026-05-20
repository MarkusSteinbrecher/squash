// State store for squash. Channels and the processed-video index are now
// DB-backed (per ADR 0003 Stage 1). Public function signatures stay stable
// so callers don't need to change; the JSON-on-disk files (channels.json,
// processed.json) are no longer authoritative.
//
// Channels are primary state — they aren't derived from markdown — so they
// live only in the DB. On first use of a fresh DB, if a legacy
// data/channels.json is present, it is imported once and renamed to
// channels.json.imported.<timestamp> so it's preserved but never read again.
// processed.json gets the same treatment.

import { readFile, rename, stat, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { paths } from "./paths.mjs";
import { openDb } from "./db/connection.mjs";
import { migrate } from "./db/migrate.mjs";

let _db = null;
let _channelMigrationDone = false;
let _processedMigrationDone = false;

async function getDb() {
  if (_db) return _db;
  _db = await openDb();
  await migrate({ db: _db });
  return _db;
}

// ─── Channels ──────────────────────────────────────────────────────────────

export async function loadChannels() {
  const db = await getDb();
  await ensureChannelsImported(db);

  const rows = db.prepare(`
    SELECT channel_id, handle, title, url, active, added_at, updated_at
    FROM channels
    ORDER BY title COLLATE NOCASE
  `).all();

  const channels = rows.map(channelRowToObject);
  const updatedAt = db.prepare(`SELECT MAX(updated_at) AS u FROM channels`).get()?.u ?? null;
  return { channels, updatedAt };
}

export async function addChannel(entry) {
  const db = await getDb();
  await ensureChannelsImported(db);

  const now = new Date().toISOString();
  const existing = db.prepare(`SELECT * FROM channels WHERE channel_id = ?`).get(entry.channelId);
  if (existing) {
    db.prepare(`
      UPDATE channels SET
        handle = COALESCE(?, handle),
        title = COALESCE(?, title),
        url = COALESCE(?, url),
        active = ?,
        updated_at = ?
      WHERE channel_id = ?
    `).run(
      entry.handle ?? null,
      entry.title ?? null,
      entry.url ?? null,
      boolToInt(entry.active, existing.active),
      now,
      entry.channelId,
    );
  } else {
    db.prepare(`
      INSERT INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.channelId,
      entry.handle ?? null,
      entry.title ?? null,
      entry.url ?? null,
      boolToInt(entry.active, 1),
      now,
      now,
    );
  }
  return loadChannels();
}

export async function updateChannel(channelId, patch) {
  const db = await getDb();
  await ensureChannelsImported(db);

  const existing = db.prepare(`SELECT * FROM channels WHERE channel_id = ?`).get(channelId);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE channels SET
      handle = COALESCE(?, handle),
      title = COALESCE(?, title),
      url = COALESCE(?, url),
      active = ?,
      updated_at = ?
    WHERE channel_id = ?
  `).run(
    patch.handle ?? null,
    patch.title ?? null,
    patch.url ?? null,
    boolToInt(patch.active, existing.active),
    now,
    channelId,
  );
  return loadChannels();
}

export async function removeChannel(channelId) {
  const db = await getDb();
  await ensureChannelsImported(db);

  db.prepare(`DELETE FROM channels WHERE channel_id = ?`).run(channelId);
  return loadChannels();
}

// ─── Processed-video index ────────────────────────────────────────────────

export async function loadProcessed() {
  const db = await getDb();
  await ensureProcessedImported(db);

  const rows = db.prepare(`
    SELECT video_id, fetched_at, transcript_path, channel_id, published_at
    FROM videos
  `).all();

  const videos = {};
  for (const r of rows) {
    videos[r.video_id] = {
      channelId: r.channel_id,
      publishedAt: r.published_at ?? null,
      transcriptFetchedAt: r.fetched_at ?? null,
      transcriptOk: r.transcript_path ? true : null,
    };
  }
  const updatedAt = db.prepare(`SELECT MAX(fetched_at) AS u FROM videos`).get()?.u ?? null;
  return { videos, updatedAt };
}

export async function markVideoProcessed(videoId, patch) {
  const db = await getDb();
  await ensureProcessedImported(db);

  // Videos in the DB have an FK to channels. Calls to markVideoProcessed
  // arrive from the pipeline, which iterates active channels — so we have
  // the channelId on hand. The patch shape extends to carry it.
  const channelId = patch.channelId ?? null;
  const publishedAt = patch.publishedAt ?? null;
  const transcriptFetchedAt = patch.transcriptFetchedAt ?? null;
  const transcriptPath = patch.transcriptOk
    ? `${paths.transcripts}/${videoId}.json`
    : null;

  const existing = db.prepare(`SELECT * FROM videos WHERE video_id = ?`).get(videoId);
  if (existing) {
    db.prepare(`
      UPDATE videos SET
        channel_id = COALESCE(?, channel_id),
        title = COALESCE(?, title),
        url = COALESCE(?, url),
        published_at = COALESCE(?, published_at),
        fetched_at = COALESCE(?, fetched_at),
        transcript_path = COALESCE(?, transcript_path)
      WHERE video_id = ?
    `).run(
      channelId,
      patch.title ?? null,
      patch.url ?? null,
      publishedAt,
      transcriptFetchedAt,
      transcriptPath,
      videoId,
    );
  } else if (channelId) {
    // Only insert if we know the channel — the videos.channel_id FK is NOT NULL.
    // Older callers that hit an error path before knowing the channel will skip
    // the insert; the legacy processed.json behavior of recording errors for
    // orphan videos is intentionally dropped (it had no consumers).
    db.prepare(`
      INSERT INTO videos (video_id, channel_id, title, url, published_at, fetched_at, transcript_path)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      videoId,
      channelId,
      patch.title ?? null,
      patch.url ?? null,
      publishedAt,
      transcriptFetchedAt,
      transcriptPath,
    );
  }

  return { videoId, ...patch };
}

// ─── Summary writes ───────────────────────────────────────────────────────

export async function recordSummary({
  videoId,
  channelId,
  channelTitle,
  title,
  url,
  publishedAt,
  body,
  model,
  summarizedAt,
  summaryPath,
}) {
  if (!videoId || !channelId || !summaryPath) {
    throw new Error("recordSummary: videoId, channelId, and summaryPath are required");
  }
  const db = await getDb();
  await ensureChannelsImported(db);

  const channelKnown = db.prepare(`SELECT 1 AS hit FROM channels WHERE channel_id = ?`).get(channelId);
  if (!channelKnown) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT OR IGNORE INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
      VALUES (?, NULL, ?, NULL, 0, ?, ?)
    `).run(channelId, channelTitle ?? null, now, now);
  }

  const trimmedBody = String(body ?? "").trim();
  const isNews = detectIsNews(trimmedBody);

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO videos (video_id, channel_id, title, url, published_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(video_id) DO UPDATE SET
        title = COALESCE(excluded.title, videos.title),
        url = COALESCE(excluded.url, videos.url),
        published_at = COALESCE(excluded.published_at, videos.published_at)
    `).run(videoId, channelId, title ?? null, url ?? null, publishedAt ?? null);

    db.prepare(`
      INSERT INTO summaries (video_id, summary_path, body, model, is_news, summarized_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(video_id) DO UPDATE SET
        summary_path = excluded.summary_path,
        body = excluded.body,
        model = excluded.model,
        is_news = excluded.is_news,
        summarized_at = excluded.summarized_at
    `).run(videoId, summaryPath, trimmedBody, model ?? null, isNews, summarizedAt ?? new Date().toISOString());

    // FTS: drop any prior row for this video, then insert the fresh one.
    db.prepare(`DELETE FROM summaries_fts WHERE video_id = ?`).run(videoId);
    db.prepare(`
      INSERT INTO summaries_fts (body, title, channel_title, video_id)
      VALUES (?, ?, ?, ?)
    `).run(trimmedBody, title ?? "", channelTitle ?? "", videoId);
  });
  tx();
}

// ─── Summary reads ────────────────────────────────────────────────────────

export async function listRecentSummaries(since) {
  const db = await getDb();
  const sinceIso = since instanceof Date ? since.toISOString() : String(since);
  const rows = db.prepare(`
    SELECT
      s.video_id        AS videoId,
      s.summary_path    AS summaryPath,
      s.body            AS body,
      s.model           AS model,
      s.summarized_at   AS summarizedAt,
      s.is_news         AS isNews,
      v.title           AS title,
      v.url             AS url,
      v.published_at    AS publishedAt,
      v.channel_id      AS channelId,
      c.title           AS channelTitle
    FROM summaries s
    JOIN videos v ON v.video_id = s.video_id
    LEFT JOIN channels c ON c.channel_id = v.channel_id
    WHERE COALESCE(v.published_at, s.summarized_at) >= ?
    ORDER BY COALESCE(v.published_at, s.summarized_at) DESC
  `).all(sinceIso);
  return rows;
}

function detectIsNews(body) {
  const firstLine = body.split("\n").find((l) => l.trim().length > 0) ?? "";
  return /^\s*[-*]?\s*Not news\b/i.test(firstLine) ? 0 : 1;
}

// ─── Digest writes ────────────────────────────────────────────────────────

const YOUTUBE_ID_RE = /youtube\.com\/watch\?v=([A-Za-z0-9_-]{6,})/g;

export async function upsertDigestRow({ date, status, mode, digestPath, approvedAt }) {
  if (!date || !status || !digestPath) {
    throw new Error("upsertDigestRow: date, status, and digestPath are required");
  }
  const db = await getDb();
  db.prepare(`
    INSERT INTO digests (date, status, mode, approved_at, digest_path)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      status      = excluded.status,
      mode        = COALESCE(excluded.mode, digests.mode),
      approved_at = COALESCE(excluded.approved_at, digests.approved_at),
      digest_path = excluded.digest_path
  `).run(date, status, mode ?? null, approvedAt ?? null, digestPath);
}

export async function refreshDigestVideos(date, body) {
  if (!date) throw new Error("refreshDigestVideos: date required");
  const db = await getDb();

  const ids = new Set();
  for (const m of String(body ?? "").matchAll(YOUTUBE_ID_RE)) ids.add(m[1]);

  const known = new Set(
    db.prepare(`SELECT video_id FROM videos`).all().map((r) => r.video_id),
  );

  const insert = db.prepare(`INSERT OR IGNORE INTO digest_videos (date, video_id) VALUES (?, ?)`);
  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM digest_videos WHERE date = ?`).run(date);
    for (const id of ids) {
      if (known.has(id)) insert.run(date, id);
    }
  });
  tx();

  return { date, video_ids: [...ids].filter((id) => known.has(id)) };
}

// ─── One-time import from legacy JSON ─────────────────────────────────────

async function ensureChannelsImported(db) {
  if (_channelMigrationDone) return;
  _channelMigrationDone = true;

  const haveRows = db.prepare(`SELECT 1 AS hit FROM channels LIMIT 1`).get();
  if (haveRows) return;
  if (!(await fileExists(paths.channels))) return;

  const raw = JSON.parse(await readFile(paths.channels, "utf8"));
  if (!Array.isArray(raw?.channels) || raw.channels.length === 0) return;

  const insert = db.prepare(`
    INSERT OR REPLACE INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const tx = db.transaction(() => {
    for (const c of raw.channels) {
      insert.run(
        c.channelId,
        c.handle ?? null,
        c.title ?? null,
        c.url ?? null,
        c.active !== false ? 1 : 0,
        c.addedAt ?? new Date().toISOString(),
        c.updatedAt ?? new Date().toISOString(),
      );
    }
  });
  tx();

  await archiveLegacy(paths.channels);
  console.log(`[squash/store] imported ${raw.channels.length} channels from channels.json → DB`);
}

async function ensureProcessedImported(db) {
  if (_processedMigrationDone) return;
  _processedMigrationDone = true;

  if (!(await fileExists(paths.processed))) return;

  // The videos table is FK-bound to channels — channels must be imported first.
  await ensureChannelsImported(db);

  const raw = JSON.parse(await readFile(paths.processed, "utf8"));
  const entries = Object.entries(raw?.videos ?? {});
  if (!entries.length) return;

  const knownChannels = new Set(
    db.prepare(`SELECT channel_id FROM channels`).all().map((r) => r.channel_id),
  );

  const insertChannel = db.prepare(`
    INSERT OR IGNORE INTO channels (channel_id, handle, title, url, active, added_at, updated_at)
    VALUES (?, NULL, NULL, NULL, 0, ?, ?)
  `);
  const insertVideo = db.prepare(`
    INSERT OR IGNORE INTO videos (video_id, channel_id, title, url, published_at, fetched_at, transcript_path)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  let imported = 0;
  const tx = db.transaction(() => {
    for (const [videoId, meta] of entries) {
      // Legacy processed.json may not record channelId per video; only the
      // pipeline knows. If we can't resolve a channel, skip — these are stale
      // and not useful as runtime state. Any videos we have summaries for
      // will be re-added when the summary parsing reaches them.
      const channelId = meta.channelId;
      if (!channelId) continue;
      if (!knownChannels.has(channelId)) {
        const now = new Date().toISOString();
        insertChannel.run(channelId, now, now);
        knownChannels.add(channelId);
      }
      const transcriptPath = meta.transcriptOk
        ? `${paths.transcripts}/${videoId}.json`
        : null;
      insertVideo.run(
        videoId,
        channelId,
        null,
        null,
        meta.publishedAt ?? null,
        meta.transcriptFetchedAt ?? null,
        transcriptPath,
      );
      imported += 1;
    }
  });
  tx();

  await archiveLegacy(paths.processed);
  if (imported) {
    console.log(`[squash/store] imported ${imported} processed-video rows from processed.json → DB`);
  }
}

async function archiveLegacy(path) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archive = `${path}.imported.${stamp}`;
  try {
    await mkdir(dirname(archive), { recursive: true });
    await rename(path, archive);
  } catch {
    // best-effort — if rename fails, leave the file alone. Worst case the
    // ensure*Imported guards short-circuit on the next call because the DB
    // is already populated.
  }
}

// ─── helpers ──────────────────────────────────────────────────────────────

function channelRowToObject(row) {
  return {
    channelId: row.channel_id,
    handle: row.handle,
    title: row.title,
    url: row.url,
    active: row.active === 1,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

function boolToInt(value, fallback) {
  if (typeof value === "boolean") return value ? 1 : 0;
  return typeof fallback === "number" ? fallback : 1;
}

async function fileExists(path) {
  try { await stat(path); return true; } catch { return false; }
}
