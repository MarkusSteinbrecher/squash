---
adr: 0003
title: Storage evolution — local SQLite as the engine, prebuilt artifacts as the public surface
date: 2026-05-20
status: Accepted
scope: project
tags: [storage, sqlite, static-site, public-bundle, search]
---

# ADR 0003 — Storage evolution: local SQLite as the engine, prebuilt artifacts as the public surface

## Context

[ADR 0001](0001-mvp-scope.md) §7 picked JSON-on-disk for state with the explicit caveat "if we outgrow this, that's the day we add one." We are not at that day yet — we have one approved digest — but the sponsor has signalled where this is going:

- More channels (tens to hundreds), more videos per day (dozens to low hundreds).
- A public site that should be *searchable* across days, channels, and stories — not just a chronological archive.
- An eventual cross-reference view ("which channels covered story X", "what's the recurring thread on topic Y across the last 30 days") — graph-shaped queries.

The current shape strains under those goals in three concrete places:

1. **`data/processed.json` is rewritten whole on every video.** Fine at hundreds, painful around 50k+.
2. **`assembleDigest` does a `readdir + readFile + parseFrontmatter` across the entire summaries folder for every run.** O(N) for every digest, even when we only care about the last 24 h.
3. **`public/` is pure static HTML.** There is no client-side search index, no JSON the page can hit. Adding cross-story search means adding either (a) a remote service the static site calls, or (b) a prebuilt index shipped with the bundle.

Adding a remote backend would violate the project's two-surface promise ([CLAUDE.md](../../CLAUDE.md) "Critical conventions"). Adding nothing would cap the project's usefulness at "today's bullets only."

This ADR establishes the storage trajectory before we add code that we'd later have to migrate from.

## Decision

Evolve storage in two stages, both preserving the rule that **the public surface is a static GitHub Pages bundle with no live backend**.

### Stage 1 — Local SQLite as the engine's database

Replace `data/channels.json`, `data/processed.json`, and the implicit index over `data/summaries/*.md` with a single SQLite database file at `data/squash.db`. Per-video transcripts and approved digest markdown files stay on the filesystem (they are immutable, large-ish, and useful out-of-band); the database holds the *index* over them plus all queryable metadata.

Schema, first cut (subject to refinement during implementation):

```sql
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
  video_id     TEXT PRIMARY KEY,
  channel_id   TEXT NOT NULL REFERENCES channels(channel_id),
  title        TEXT,
  url          TEXT,
  published_at TEXT,                 -- ISO 8601
  fetched_at   TEXT,                 -- when we pulled the transcript
  transcript_path TEXT,              -- data/transcripts/<id>.json
  duration_seconds INTEGER
);

CREATE TABLE summaries (
  video_id        TEXT PRIMARY KEY REFERENCES videos(video_id),
  summary_path    TEXT NOT NULL,     -- data/summaries/<id>.md
  body            TEXT NOT NULL,     -- denormalized for FTS + portable export
  model           TEXT,
  is_news         INTEGER,           -- nullable; null = unevaluated
  summarized_at   TEXT NOT NULL
);

CREATE TABLE digests (
  date            TEXT PRIMARY KEY,  -- YYYY-MM-DD
  status          TEXT NOT NULL,     -- 'draft' | 'approved'
  mode            TEXT NOT NULL,     -- 'by-channel' | 'editorial'
  approved_at     TEXT,
  digest_path     TEXT NOT NULL      -- data/digests/<date>.md
);

CREATE TABLE digest_videos (
  date         TEXT NOT NULL REFERENCES digests(date),
  video_id     TEXT NOT NULL REFERENCES videos(video_id),
  PRIMARY KEY (date, video_id)
);

CREATE VIRTUAL TABLE summaries_fts USING fts5(
  body, title, channel_title,
  content='', tokenize='unicode61 remove_diacritics 2'
);
```

This gets us:

- O(1) dedupe instead of "rewrite the whole processed.json."
- Range queries by window (`published_at BETWEEN ? AND ?`) without a full filesystem scan.
- Full-text search across summaries via FTS5, built into SQLite.
- A join table (`digest_videos`) for "which videos contributed to which digest" — the basis for the future cross-reference view.

Implementation constraints:

- **One file, no service.** SQLite stays embedded. No `sqlitestudio`-required tooling.
- **Driver: `better-sqlite3`.** Synchronous API matches our pipeline's straight-line style and avoids promise-spaghetti for what is fundamentally a local read.
- **Migrations are forward-only, numbered, idempotent.** `tools/lib/db/migrations/NNNN-name.sql`, applied by a `tools/lib/db/migrate.mjs` that records applied versions in a `schema_migrations` table. No ORM.
- **The database file is gitignored.** Channels are configuration, not code (per CLAUDE.md). We may later commit a `data/channels.seed.json` as a portable seed, generated from the DB on demand.
- **Markdown files remain the source of truth for human-readable artifacts.** The DB indexes them; it doesn't replace them. Rebuild-from-files must always work — there is a `tools/lib/db/rebuild.mjs` that drops and reconstructs `squash.db` from `data/summaries/*.md` and `data/digests/*.md`.

### Stage 2 — Prebuilt search artifacts shipped in `public/`

The public site stays static, but the build step is allowed to ship *data files* alongside the HTML, generated by the same local engine that owns `squash.db`. Two artifacts, both committed under `public/`:

1. **`public/data/index.json`** — flat array of approved-story metadata (date, channel, title, url, snippet, digest-day) for cross-day browsing and filter UIs. Targeted at a few hundred KB; gzip-friendly.

2. **`public/data/search.db`** — a *separate*, read-only SQLite file containing only the FTS table over approved-digest content (not drafts, not per-video summaries unless the sponsor opts in). Loaded in the browser via `sql.js` (or `wa-sqlite`) for client-side full-text search across the entire archive without a server.

   - Sized expectation: ~5 KB per indexed digest. 1000 digests ≈ 5 MB — well under the GH Pages bundle budget (CLAUDE.md says < 1 MB *without images*; FTS data is a deliberate exception we account for here).
   - Built by `tools/build-search-index.mjs` during `npm run export`. Idempotent — runs from the engine DB, doesn't touch it.
   - Loaded lazily by `public/js/search.js` only when the user actually invokes search, so the default page-load cost stays the same as today.

These artifacts replace zero existing functionality. The HTML pages render at build time from the engine DB exactly as they do today from markdown files; the search index is additive.

### Graph-shaped queries (deferred)

Cross-story / cross-channel "graph" queries — story X covered by channels A, B, C; recurring theme Y across 30 days — are valuable but **not** the next step. SQLite with a few JOINs covers the realistic queries for the next year of archive growth. A dedicated graph DB (Kuzu, Neo4j) earns its keep only when we have queries that genuinely need multi-hop traversal, which we don't yet. This is explicitly listed under [§Revisit when](#revisit-when).

## Alternatives considered

- **Stay on JSON-on-disk.** Cheapest, and fine *if* we never ship public search. We're choosing to ship public search, so this stops being viable around the same milestone.
- **Postgres (local or hosted).** Overkill for single-machine state. Adds an external service. The static-bundle search problem isn't helped by it — the public site still can't reach a Postgres without a backend.
- **Kuzu / Neo4j as the engine DB now.** Premature. We don't have queries that need graph traversal. Indexes and joins in SQLite cover the realistic shape of "which channels covered story X" via the existing `digest_videos` table plus FTS. Re-evaluate once we have ≥ 6 months of archive and a sponsor query that SQL genuinely struggles with.
- **Live API on a separate host (Cloudflare Worker, Fly.io) backing the public site.** Violates the "two surfaces, never blur them" rule. Adds an operational surface (deploy, secrets, uptime) for a project whose explicit charter is local-only ingest + static archive.
- **Algolia / Meilisearch hosted index.** Solves the search problem but reintroduces a paid third-party dependency for a hobby project, and pushes us off the "no secrets in the public bundle" line if not configured carefully. Worth considering only if the prebuilt-FTS approach falls over.

## Consequences

**Now easier:**

- Dedupe, windowed queries, "which digest does this video belong to" become trivial SQL.
- Full-text search across the entire archive becomes possible without a backend.
- Migration to richer storage later (graph DB, Postgres) is mechanical — we already have a normalized schema; we wouldn't have one if we'd grown the JSON files instead.
- Editorial digest mode gains a real source of truth for "which summaries were used / dropped" (table-backed instead of regrep-from-markdown).

**Now harder:**

- One more thing to keep coherent: the DB *and* the markdown files. Mitigation: the rebuild script (`tools/lib/db/rebuild.mjs`) is the contract — if it breaks, the DB is wrong. CI (when we add it) should run rebuild on every PR.
- `better-sqlite3` is a native module; first install on a new machine requires a working C toolchain. Acceptable for a single-developer local project; flagged here so it's not a surprise.
- The `public/` bundle stops being "pure HTML" once we ship a `.db` file and `sql.js` for search. The "no JS that calls APIs" rule from [architecture.md](../architecture.md) still holds — the JS reads a static file shipped with the bundle, not a remote API — but the spirit-of-the-rule deserves an explicit carve-out, which this ADR provides.

**Follow-up work this ADR commits us to:**

- A migration tool and the initial schema migration.
- A `tools/lib/db/rebuild.mjs` that reconstructs `squash.db` from the markdown sources, idempotent.
- A `tools/build-search-index.mjs` that produces `public/data/search.db` + `public/data/index.json`.
- A `public/js/search.js` that lazy-loads `sql.js` and runs FTS in the browser.
- An update to [`architecture.md`](../architecture.md) reflecting Stage 1 once it lands, and Stage 2 separately.
- Refresh [`README.md`](README.md) (the decisions index) with this ADR.

**What we are *not* committing to here:**

- A graph DB.
- A backend service for the public site.
- Auto-publication (still human-in-the-loop per [ADR 0001](0001-mvp-scope.md)).
- Replacing `claude -p` ([ADR 0002](0002-llm-via-subscription-cli.md)).

## Revisit when

- The public archive passes ~1000 digests, or `public/data/search.db` passes ~10 MB gzipped — at which point we should sharpen the FTS index (drop low-value fields, segment by year).
- A sponsor query requires multi-hop traversal that SQL recursive CTEs make ugly. Then file ADR NNNN proposing a graph DB and the migration path.
- We start running squash on more than one machine. Then the "DB file is gitignored" rule needs to change, or we need a sync story.
- We need scheduled / unattended runs from a server without the Claude OAuth session — at which point [ADR 0002](0002-llm-via-subscription-cli.md) is revisited *and* this ADR's "single machine" assumption gets re-examined.

## References

- [ADR 0001 — MVP scope](0001-mvp-scope.md) §7 (the "JSON-on-disk for now" line this ADR evolves).
- [ADR 0002 — LLM access via subscription CLI](0002-llm-via-subscription-cli.md) (sibling: same "stay local, stay simple, evolve when forced" pattern applied to LLM access).
- [architecture.md](../architecture.md) — current data layout and two-surface model.
- [CLAUDE.md](../../CLAUDE.md) "Critical conventions" — two-surface rule, public-bundle constraints.
- [Wiki decisions convention](~/Code/HQ/wiki/conventions/decisions.md) — format used here.
