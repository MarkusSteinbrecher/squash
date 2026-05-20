-- Initial schema for squash. See ADR 0003 (design/decisions/0003-storage-evolution.md).
--
-- Stage 1: the DB indexes markdown sources rather than replacing them. Every
-- row in summaries / digests has a *_path column pointing at the canonical
-- markdown file. The DB must be reconstructable from those files at any time
-- via tools/lib/db/rebuild.mjs.

CREATE TABLE channels (
  channel_id   TEXT PRIMARY KEY,
  handle       TEXT,
  title        TEXT,
  url          TEXT,
  active       INTEGER NOT NULL DEFAULT 1,
  added_at     TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE videos (
  video_id          TEXT PRIMARY KEY,
  channel_id        TEXT NOT NULL REFERENCES channels(channel_id),
  title             TEXT,
  url               TEXT,
  published_at      TEXT,
  fetched_at        TEXT,
  transcript_path   TEXT,
  duration_seconds  INTEGER
);

CREATE INDEX idx_videos_channel       ON videos(channel_id);
CREATE INDEX idx_videos_published_at  ON videos(published_at);

CREATE TABLE summaries (
  video_id        TEXT PRIMARY KEY REFERENCES videos(video_id),
  summary_path    TEXT NOT NULL,
  body            TEXT NOT NULL,
  model           TEXT,
  is_news         INTEGER,           -- nullable; null = unevaluated
  summarized_at   TEXT NOT NULL
);

CREATE INDEX idx_summaries_summarized_at ON summaries(summarized_at);

CREATE TABLE digests (
  date          TEXT PRIMARY KEY,    -- YYYY-MM-DD
  status        TEXT NOT NULL,       -- 'draft' | 'approved'
  mode          TEXT NOT NULL,       -- 'by-channel' | 'editorial'
  approved_at   TEXT,
  digest_path   TEXT NOT NULL
);

CREATE TABLE digest_videos (
  date      TEXT NOT NULL REFERENCES digests(date),
  video_id  TEXT NOT NULL REFERENCES videos(video_id),
  PRIMARY KEY (date, video_id)
);

-- Self-contained FTS5 (not contentless). rebuild.mjs populates it directly
-- alongside the summaries table. Searchable columns: the summary body, the
-- video title, and the channel title (so a search for "Anthropic" hits the
-- channel name, the title, or the body equally). video_id is UNINDEXED so
-- callers can read it back without a join. We pay ~2x storage on these
-- columns vs. contentless mode; that's negligible for our scale and
-- required so the browser-side reader (Stage 2) can return snippets.
CREATE VIRTUAL TABLE summaries_fts USING fts5(
  body,
  title,
  channel_title,
  video_id UNINDEXED,
  tokenize='unicode61 remove_diacritics 2'
);
