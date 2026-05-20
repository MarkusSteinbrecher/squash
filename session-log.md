# Session log

Append-only; per the [session-log convention](https://github.com/MarkusSteinbrecher/HQ/blob/main/wiki/conventions/session-log.md). Single-file shape for now — switch to a `session-logs/` directory if concurrent PRs make this a hot conflict surface (as happened in rrrecipe).

```sh
grep '^## ' session-log.md | tail -10   # last 10 entries
```

---

## 2026-05-19 — Project bootstrap

What was done:
- Created the squash project scaffold: `CLAUDE.md`, `README.md`, `.gitignore`, `package.json` stub, `design/architecture.md`, `design/decisions/0001-mvp-scope.md`, this log.
- Linked `AGENTS.md` → `CLAUDE.md` (model-agnostic mirror).
- Created the wiki project page at `~/Code/HQ/wiki/projects/squash/README.md` and added squash to `wiki/index.md` and `wiki/portfolio.md` (under *Next*).

What changed in the world:
- New repo home on disk at `~/Code/squash`. Git remote is `https://github.com/MarkusSteinbrecher/squash.git` (empty repo, no commits yet).
- HQ wiki now knows about squash.

Open / next:
- Decide LLM provider — ADR 0002.
- Vendor the YouTube transcript libs from rrrecipe (`tools/lib/youtube-transcript.mjs`, `tools/lib/transcripts.mjs`) and the channel-expansion script.
- Stand up the minimal admin server: add/remove channel + list channels. JSON-on-disk only.
- First end-to-end smoke: one channel → one transcript → one per-video summary printed to stdout. No digest yet.

## 2026-05-19 — End-to-end terminal smoke

What was done:
- ADR 0002: use subscription LLMs via subprocess CLI (today: `claude -p`). No API keys in MVP.
- Vendored `tools/lib/youtube-transcript.mjs` + `tools/lib/transcripts.mjs` from rrrecipe (lift-date header in each).
- Wrote `tools/lib/youtube-channel.mjs` — channel-handle → UC… resolution + RSS-feed reader (no YouTube Data API key needed; uses the public feed at `feeds/videos.xml?channel_id=`).
- Wrote `tools/lib/store.mjs` (JSON-on-disk for channels + processed-video index), `tools/lib/paths.mjs`, `tools/lib/cli.mjs`, `tools/lib/llm.mjs`.
- CLIs: `add-channel.mjs`, `list-channels.mjs`, `list-recent.mjs`, `fetch-transcript.mjs`, `summarize-video.mjs`.
- Wired `npm run channel:add | channel:list | recent | transcript | summarize`.

Smoke run (full pipeline):
1. `npm run channel:add -- --input "@aiexplained-official"` → resolved to `UCNJ1Ymd5yFuUPtn21xtRbbw`, "AI Explained".
2. `npm run recent -- --hours 8760 --json` → 15 videos from the RSS feed.
3. `npm run transcript -- --video jz0rNhfAKo8` → 97 blocks, auto-generated EN, cached to `data/transcripts/jz0rNhfAKo8.json`.
4. `npm run summarize -- --video jz0rNhfAKo8 --title "GPT 5.5 Arrives…" --channel "AI Explained"` → 5-bullet news summary at `data/summaries/jz0rNhfAKo8.md`. Clean, on-topic, ~30s wall-clock via `claude -p --model sonnet`.

Open / next:
- Build the admin server: HTTP routes for channel CRUD + "run pipeline for last N hours" trigger, served alongside a tiny Vite SPA.
- Define digest assembly: `tools/squash-digest.mjs` that gathers approved summaries from a day window and produces `data/digests/YYYY-MM-DD.draft.md`.
- Approval flow: admin UI reviews/edits the draft, marks it approved → file moves to `YYYY-MM-DD.md` (immutable).
- Export step: render approved digests to `public/digests/YYYY-MM-DD.html` + update `public/index.html`. Plain static, no JS.
- GitHub Pages workflow at `.github/workflows/pages.yml`, serving `public/` from `main`.
- Initial git commit. Repo currently has no commits.

## 2026-05-19 — Pipeline + admin UI + static export end-to-end

What was done:
- Pipeline orchestrator: `tools/lib/pipeline.mjs` (library) + `tools/run-pipeline.mjs` (CLI). Same code path used by the admin server's `/api/pipeline` route.
- Digest assembly + approval lifecycle: `tools/lib/digest.mjs` (assemble / approve / list / read / save-draft) + `tools/squash-digest.mjs` CLI.
- Admin HTTP server at `src/admin/server.mjs` (plain `node:http`, ~150 LOC) serving:
  - static `index.html`, `style.css`, `app.js` from `src/admin/`
  - `/api/channels` (CRUD), `/api/recent`, `/api/pipeline`, `/api/digests` (list / read / assemble / save-draft / approve)
- Admin UI at `src/admin/{index.html,style.css,app.js}` — dark, single-page, vanilla. Channel add/disable/remove, recent-feed peek, run-pipeline with live log, digest review + edit + approve.
- Static exporter: `tools/lib/markdown.mjs` (tiny H1–H3 + p + ul + inline-link converter) + `tools/export-site.mjs` rendering approved digests into `public/` (index + per-day pages + stylesheet).
- GitHub Pages workflow at `.github/workflows/pages.yml`: deploys `public/` on push to `main`. `public/` is committed (generated locally by `npm run export`).
- Pivoted CLAUDE.md off "Vite + TypeScript" for the admin UI — plain HTML/CSS/JS is enough and runs without a build step. Revisit if the UI grows past ~300 LOC.
- Updated `npm run` scripts: `dev` (admin server), `pipeline`, `digest`, `export`.

What changed in the world:
- Repo has a working two-surface architecture: admin (private, http://127.0.0.1:5757) and public (`public/` deployable to GH Pages).
- First approved digest at `data/digests/2026-05-19.md`; first published page at `public/digests/2026-05-19.html`.
- Smoke run via admin server confirmed: GET `/`, `/style.css`, `/app.js`, `/api/channels`, `/api/digests` all 200; channel list shows AI Explained; digest list shows draft (later approved).

Open / next:
- Initial git commit + push. Verify GH Pages enabled in repo settings (source = GitHub Actions).
- Add more AI-news channels (Two Minute Papers, Yannic Kilcher, Matthew Berman, …) and run a fresh pipeline window to see how the digest scales.
- Consider committing `data/channels.json` + approved `data/digests/*.md` for portability (currently both are gitignored).
- Probably want a second pass on the summarization prompt once we have ~20 summaries to compare — too dry vs. too breathless will become obvious.
- If we want unattended scheduled runs (cron / GH Actions), we'll need to file ADR 0003 for an API-key path; subscription auth doesn't work on a headless runner.

## 2026-05-20 — Local validation + storage direction

What was done:
- Paused the GH Pages workflow's `push:` trigger so any future `git push` of `public/` won't auto-deploy (committed locally; not pushed). Project is in local-only validation mode.
- Filed and accepted ADR 0003 (storage evolution): Stage 1 = swap JSON-on-disk for a local SQLite DB indexing the markdown sources; Stage 2 = at export time, ship a read-only `search.db` + `index.json` into `public/data/` for client-side FTS via `sql.js`. Graph DB deferred until SQL+FTS demonstrably fails on a real query.
- Seeded 7 AI-news channels via the admin API (AI Daily Brief, AI Explained, Two Minute Papers, Yannic, Matthew Berman, Matt Wolfe, AI Search). Note: Yannic Kilcher's channel now resolves to "Yannic Out Of Distribution" (he rebranded — same UC ID continues).
- First real digest of the new local flow: `data/digests/2026-05-20.md`, by-channel mode, 1 video (The AI Daily Brief — "9 Codex Tips from the Codex Team"). Exported to `public/digests/2026-05-20.html`.
- Deleted the orphan `public/digests/2026-05-19.html` from the bootstrap session: its source markdown (`data/digests/2026-05-19.md`) was gitignored and is gone from this checkout, so the file was reachable by URL but unlinked from `public/index.html`. Cleaner to delete than to fake-restore.

Observations from the run:
- The per-video summarizer correctly prefixed Matt Wolfe's viral-post-reaction video with `Not news:`. `by-channel` mode does NOT filter on that tag (only `editorial` mode does) — but in this run the Matt Wolfe summary finished *after* the digest was assembled, so it didn't matter. Worth remembering: re-running the pipeline after assembly won't backfill the already-frozen digest (immutability rule, working as intended).
- Only 2 of 7 channels produced summarized videos in the 24h window. The rest had no recent uploads in-window. Not a bug, just thin-day signal — confirms `editorial` mode will only earn its keep on multi-channel days.

Open / next:
- Start Stage 1 of ADR 0003. Shape:
  1. Add `better-sqlite3` (first prod dependency in this repo).
  2. Land migration runner at `tools/lib/db/migrate.mjs` + `schema_migrations` table.
  3. Initial migration `0001-initial.sql` with the schema from ADR 0003 (channels, videos, summaries, digests, digest_videos, FTS5).
  4. `tools/lib/db/rebuild.mjs` that reads `data/channels.json` + `data/processed.json` + `data/summaries/*.md` + `data/digests/*.md` and populates the DB. Idempotent. This is the contract: the DB is reconstructable from markdown.
  5. Small CLI `tools/squash-db.mjs` with `migrate | rebuild | status` subcommands.
  6. Smoke against current `data/`: rebuild should yield 7 channels, 2 videos, 2 summaries, 1 approved digest, 1 draft.
- Defer to a later commit series: swapping `tools/lib/store.mjs` and `tools/lib/digest.mjs` to read from the DB instead of JSON/folder-scan. Until then the DB is additive and verifiable, not load-bearing.
- Eventually file an ADR 0004 for the API-key path (cron / GH Actions runs) — placeholder mentioned in the previous entry; not urgent while we're local-only.

## 2026-05-20 — Stage 1 of ADR 0003 landed (engine DB, additive)

What was done:
- Added `better-sqlite3 ^12.10.0` as the project's first prod dependency. SQLite 3.53.1 with FTS5; prebuilt binary, no native compile needed on this Mac.
- New `tools/lib/db/` module:
  - `connection.mjs` — `openDb()` with the pragmas we always want (WAL, foreign_keys ON, NORMAL sync, temp_store MEMORY).
  - `migrate.mjs` — forward-only numbered migrations, applied versions tracked in `schema_migrations`. Idempotent re-run; no rollback by design.
  - `migrations/0001-initial.sql` — channels, videos, summaries, digests, digest_videos, and an `summaries_fts` virtual table. (Initially drafted as contentless FTS5 per ADR 0003; revised to self-contained during smoke when contentless mode returned NULL columns on SELECT — Stage 2 needs snippets back, so we pay ~2x storage on the FTS columns. Acceptable at our scale. ADR text unchanged; the migration carries an inline note explaining the choice.)
  - `rebuild.mjs` — reads `channels.json` + `processed.json` + `summaries/*.md` + `digests/*.md`, drops all rows, and re-inserts. Async file I/O happens up front; the writes run in one synchronous transaction (better-sqlite3 rule). Recovers digest→video edges by scraping `youtube.com/watch?v=<id>` URLs from the rendered markdown. Warnings (not errors) for orphan channels / missing videos.
- New CLI `tools/squash-db.mjs` with `migrate | rebuild | status` subcommands, wired to `npm run db -- <sub>`.
- Smoke against current `data/`: rebuild yields the expected counts (7 channels, 2 videos, 2 summaries, 1 approved digest, 1 digest_video edge, 2 FTS rows). FTS searches for "Codex", "monet", and "Anthropic OR XAI" return the right rows with `snippet()` highlighting.

Design choices worth remembering:
- `digests` table has PK on `date`; when approved + draft markdown both exist for the same date, only the approved row lives in the DB (the engine's "current state"). The draft markdown file is preserved on disk for diff purposes. This differs from `digest.mjs.listDigests()` which returns both as separate items by walking the filesystem. We'll reconcile when (and only when) we swap the store to read from the DB.
- DB and WAL files (`data/squash.db*`) are covered by the existing `data/` gitignore — no commit risk.
- The DB is **additive**, not load-bearing. `store.mjs` and `digest.mjs` still drive on JSON-on-disk and the markdown folder-scan. Nothing in the runtime path depends on the DB yet. Swapping call sites is a separate, larger commit series.

Open / next:
- Plan the store/digest swap. Probably staged: (a) channels CRUD in `store.mjs` → DB, (b) processed-video index → DB, (c) `assembleDigest`'s folder-scan → DB query. Each step has a unit-of-failure boundary so we can revert independently.
- Stage 2 (still ADR 0003): `tools/build-search-index.mjs` to produce `public/data/search.db` + `public/data/index.json` during `npm run export`. Plus `public/js/search.js` for browser-side FTS via `sql.js` or `wa-sqlite`.
- The previously-noted ADR 0004 (API-key path for unattended runs) — still on the back burner; we're local-only.

## 2026-05-20 — Runtime swap part 1: channels + processed index on DB

What was done:
- Rewrote `tools/lib/store.mjs` to talk to the DB instead of `channels.json` / `processed.json`. Public function shape preserved:
  - `loadChannels()`, `addChannel(entry)`, `removeChannel(channelId)` now run against the `channels` table.
  - New `updateChannel(channelId, patch)` for partial updates (admin server PATCH no longer does load + mutate + save).
  - `loadProcessed()`, `markVideoProcessed(videoId, patch)` run against the `videos` table. The patch now needs to carry `channelId` when creating a new row (the videos FK is NOT NULL).
- One-time legacy migration: on first call into store.mjs, if `data/channels.json` (or `data/processed.json`) is present and the table isn't empty, the JSON is imported into the DB and the file is renamed to `<name>.json.imported.<ISO timestamp>` so it's preserved but never read again. Lazy: triggers when the relevant code path first runs, not at module load.
- Threaded `channelId` (and `title` / `url` / `publishedAt` where available) through every `markVideoProcessed` call site in `pipeline.mjs`. Standalone CLIs (`summarize-video.mjs`, `fetch-transcript.mjs`) deliberately keep their old signatures — they'll silently no-op the DB update when called outside a pipeline context that knows the channel. Those CLIs are debug tools; the canonical entry is `npm run pipeline`.
- `src/admin/server.mjs` PATCH route now calls `updateChannel(id, { active })` directly.
- `tools/lib/db/rebuild.mjs` no longer touches the channels table. Channels are **primary state**, not derived from markdown (a channel can exist with no summaries). The rebuild now only resets the derived tables: videos, summaries, summaries_fts, digests, digest_videos. Updated header doc + warnings reflect this. Synthetic-channel insert remains as a safety net for summaries whose channel has been removed.
- Updated `CLAUDE.md`: Stack "Storage" line now points at SQLite (per ADR 0003); "Channels are configuration" still holds, just with the DB as the writer instead of channels.json.

Smoke (after wiping `data/squash.db` for a clean import test):
- First `loadChannels()` imported 7 channels from the legacy file and renamed it to `channels.json.imported.2026-05-20T18-41-08-620Z`.
- CRUD via direct function calls and via the admin server HTTP API both work (PATCH active toggle confirmed end-to-end).
- `npm run db -- rebuild` leaves channels intact and re-derives videos + summaries + digests from markdown. Counts unchanged: 7/2/2/(1/0)/1/2.
- `loadProcessed()` triggered the processed.json import; the file was archived after a no-op import (the videos table was already populated from the summary rebuild — `INSERT OR IGNORE` correctly skipped duplicates).

Design notes worth carrying forward:
- The `_db` connection in store.mjs is opened lazily and reused. Each call returns prepared statements freshly because we're not bottlenecked on prepare cost — keeps the code simple.
- The legacy `summaryOk` / `transcriptOk` / `summaryError` / `transcriptError` flags were write-only in the JSON era (nothing read them back from disk; consumers only read them off the in-memory pipeline `report`). They're dropped from the DB shape — pipeline reports still expose them, so the admin UI's "! transcript:" / "! summary:" error lines keep working.

Open / next (Stage 1 runtime swap, continued):
- `tools/lib/digest.mjs` `loadRecentSummaries` still walks `data/summaries/*.md`. Swap to a DB query (`SELECT … FROM summaries JOIN videos … WHERE published_at >= ?`). Then `editorial.mjs` benefits automatically.
- `assembleDigest` and `approveDigest` write the digest markdown file but don't insert/update the `digests` row. Add the DB write so the table tracks reality without a rebuild.
- `listDigests` is the one place where filesystem listing remains the source of truth (because the DB's `digests` table is keyed by date and can't represent draft + approved coexisting). Leave it alone or add a `draft_path` column to the digests row — TBD.
- After the digest swap, the JSON callsites are gone and the legacy `.imported.*` files can be deleted.
- Then Stage 2: `tools/build-search-index.mjs` + `public/data/search.db` + `public/js/search.js`.

## 2026-05-20 — Runtime swap part 2: summaries on DB

What was done:
- `tools/lib/store.mjs` gains two functions:
  - `recordSummary({ videoId, channelId, channelTitle, title, url, publishedAt, body, model, summarizedAt, summaryPath })` — upserts the video row, upserts the summary, replaces the FTS row for that videoId. All inside one transaction. Idempotent: re-recording the same video updates instead of duplicating.
  - `listRecentSummaries(since)` — `SELECT … FROM summaries JOIN videos LEFT JOIN channels WHERE COALESCE(published_at, summarized_at) >= ? ORDER BY … DESC`. Returns a flat row shape with `summaryPath`, `body`, `videoId`, `title`, `channelTitle`, `publishedAt`, `summarizedAt`, etc.
- `tools/lib/digest.mjs` `loadRecentSummaries` rewritten to call `listRecentSummaries` and adapt the rows back into the legacy `{ path, frontmatter, body }` shape so `renderByChannelDigest`, `renderEditorialDigest`, `groupByChannel`, and `editorial.mjs` keep working unchanged.
- `tools/lib/pipeline.mjs` `ensureSummary`: after writing the markdown file, also calls `recordSummary` so new summaries land in the DB inline — no rebuild needed between a pipeline run and a digest assemble.
- Standalone CLI `tools/summarize-video.mjs` deliberately left alone — it doesn't know `channelId` from its CLI args, so the DB write would be incomplete. The summary markdown still lands on disk; `npm run db -- rebuild` recovers the row from the frontmatter.

Smoke:
- `listRecentSummaries(48h window)` returns both existing summaries (Matt Wolfe + AI Daily Brief) in expected order.
- `assembleDigest({ date: '2026-05-19', hours: 48, mode: 'by-channel' })` produces a valid draft from DB rows; markdown matches what the old folder-scan would have produced. Test artifact removed.
- `recordSummary` round-trip: insert a synthetic row, FTS finds it; re-insert with new body, FTS drops the old row and finds new only (no duplicate). Cleanup verified.
- `npm run db -- rebuild` still yields the same counts (7/2/2/(1/0)/1/2) — the swap didn't disturb the rebuild path.

Open / next (still Stage 1):
- `assembleDigest` and `approveDigest` need to write the `digests` table inline (today they only touch markdown). For now the table stays current via rebuild; that's enough for the engine to function but means the DB shows stale state for unrebuilt digests.
- `listDigests` decision: keep as filesystem walk (drafts coexisting with approved is a filesystem-only concept the DB's `date PK` can't represent), or add a `draft_path` column to `digests` rows. Lean: leave filesystem walk for the UI list; the DB tracks the canonical/current state.
- Then we can finally delete the archived `*.imported.*` files and the JSON-read code paths that already turned dead.
- Stage 2: ship the search.db + index.json artifacts to `public/data/` during `npm run export`.

## 2026-05-20 — Runtime swap part 3: digests on DB + live pipeline smoke

What was done:
- Drove a real pipeline run through the admin server against a 24h window. Two new videos summarized: AI Explained "Two Rival Bets on AGI: Google I/O Highlights" (`o_av1b9rs2g`) and Matthew Berman "Google CEO interview" (`IB7IW6zX-H0`). The two previously-summarized videos correctly reported as cached. DB row counts grew from 2 → 4 (videos, summaries, summaries_fts) *without a rebuild* — confirming the inline `recordSummary` path in `pipeline.mjs` works on real data. FTS searches for "Google" return both new summaries with proper snippets.
- Added two DB helpers in `tools/lib/store.mjs`:
  - `upsertDigestRow({ date, status, mode, digestPath, approvedAt })` — INSERT … ON CONFLICT(date) DO UPDATE. Approved_at and mode use COALESCE so partial updates don't wipe previously-set fields.
  - `refreshDigestVideos(date, body)` — scrapes `youtube.com/watch?v=<id>` URLs from the digest body, joins against the known `videos` table, and replaces the `digest_videos` rows for that date inside a transaction. The same regex the rebuild uses, so behavior matches.
- `tools/lib/digest.mjs` now writes the DB inline at three points:
  - `assembleDigest` — writes the draft markdown, then upserts the digests row + refreshes digest_videos. *Skips the DB write if approved already exists on disk* — re-rendering a draft alongside an approved digest must not flip the canonical state back to draft. The approved row stays approved; the new draft is purely informational.
  - `saveDraft` — after writing the markdown edits, re-parses frontmatter (for mode) and refreshes digest_videos based on whatever URLs the user kept/changed.
  - `approveDigest` — flips the digests row to `status='approved'`, sets `approved_at`, updates `digest_path` to point at the immutable approved file, and re-derives `digest_videos` from the approved body (in case `saveDraft` had introduced changes).
- `listDigests` deliberately stays as a filesystem walk. The DB's PK on `date` can't represent draft + approved coexisting (which the UI list wants to surface); the filesystem can. This is the one "filesystem leads" exception, documented inline.

Smoke (script run end-to-end):
- `assembleDigest({ date: '2026-05-19', hours: 48, mode: 'by-channel' })` → 4 summaries grouped into 4 channels; DB row inserted as `status='draft'`; `digest_videos` has 4 rows linking the digest to the 4 videoIds.
- `approveDigest('2026-05-19')` → DB row flipped to `status='approved'` with `approved_at` and `digest_path` pointing at the immutable file. `digest_videos` re-derived from approved body, same 4 IDs.
- `assembleDigest({ ..., force: true })` on the now-approved date → draft markdown re-rendered but DB row *stays* `status='approved'`. The "approved is the canonical state" invariant holds.
- Test artifacts cleaned up; admin server restarted to pick up the new digest.mjs; `npm run export` regenerated `public/index.html` + the one approved digest page.

Net result: the engine's DB-backed state is **fully in sync** with the markdown filesystem after every pipeline run, digest assembly, draft edit, and approve. Rebuild is now only needed for recovery / corruption / one-off integrity checks, not as part of any normal flow.

Open / next:
- Delete the archived `data/channels.json.imported.*` and `data/processed.json.imported.*` files once we're comfortable — the JSON read paths are now fully dead code. (No rush; they live inside `data/` which is gitignored.)
- Stage 2: `tools/build-search-index.mjs` → write `public/data/search.db` (read-only FTS over approved digests) + `public/data/index.json` (flat metadata for browsing UIs) during `npm run export`. Then `public/js/search.js` to read it client-side via `sql.js` or `wa-sqlite`. Cap on `public/data/search.db` size in the export step so we notice if we overshoot the bundle budget.

## 2026-05-20 — Stage 2 part 1: search.db + index.json shipped to public/data/

What was done:
- New `tools/build-search-index.mjs`:
  - Opens `data/squash.db` read-only.
  - For every approved digest: reads the markdown body, joins through `digest_videos` → `videos` → `channels` to derive per-digest channel list + video count.
  - Writes `public/data/search.db` — a single FTS5 virtual table `digests_fts(date UNINDEXED, body)` with `tokenize='unicode61 remove_diacritics 2'`. `VACUUM`s the file to keep the shipped artifact compact.
  - Writes `public/data/index.json` — flat array `{ date, mode, approvedAt, videoCount, channelCount, channels[], snippet, url }` per approved digest. No `generatedAt` field — kept byte-stable so git diffs only reflect real content changes.
- Wired into `npm run export` (so `npm run export` now produces HTML + search artifacts in one shot). Failure in the search-index build doesn't fail the overall export — the archive is still readable without search.
- New paths in `tools/lib/paths.mjs`: `publicData`, `publicSearchDb`, `publicIndexJson`.
- New `npm run build-search` for running the build standalone.

Smoke:
- `npm run export` → wrote 1 digest page, 1 FTS row, 1 index entry. `search.db` is 24 KB (FTS5 overhead is most of the file at this scale — will dilute as we add digests); `index.json` is 569 B.
- Opened `search.db` read-only from a separate Node process and ran:
  - `MATCH 'Codex'` → 1 hit with `<b>Codex</b>` highlighting.
  - `MATCH 'Anthropic OR Cloudflare'` → 1 hit with multi-term snippet.
  - `bm25(digests_fts) AS rank` → returns a numeric ranking.
- Byte-stability: ran `npm run export` twice; both `search.db` and `index.json` produced identical MD5 hashes the second time. No phantom git diffs from rebuilds.

Open / next:
- Stage 2 part 2 — the browser side. `public/js/search.js` that lazy-loads `sql.js` and queries `search.db` for FTS + bm25 ranking. Wire a search input into `public/index.html` + a result list. Decide: bundle `sql.js` (commits ~700 KB wasm) or fetch from a CDN. Bundling matches the "no external runtime fetches" stance; the cost is one-time on first search.
- Decide whether the per-digest snippet in `index.json` is sufficient as a "no-JS fallback" or whether we need a server-rendered archive page that's already filterable by channel.
- Future enhancement: also index per-video summaries (currently only digest bodies). Would 5x-10x the search.db size but gives much more granular results.

## 2026-05-20 — Stage 2 part 2: browser-side FTS UI

What was done:
- Vendored `sql.js@1.14.1` (added as a dev-dep). New `tools/vendor-sql.mjs` + `npm run vendor-sql` copies `sql-wasm.js` (46 KB) and `sql-wasm.wasm` (660 KB) into `public/vendor/`. Re-run on every sql.js version bump.
- New `public/js/search.js` (~165 LOC, vanilla browser ES, no build step):
  - Lazy-loads `/vendor/sql-wasm.js` on the first keystroke. Initializes sql.js with `locateFile: /vendor/${file}` so the wasm fetch stays on-origin.
  - `fetch('/data/search.db')` → `new SQL.Database(Uint8Array)` (one-time, reused).
  - Runs `SELECT date, snippet(..., '<mark>', '</mark>', '…', 18), bm25(...) FROM digests_fts WHERE digests_fts MATCH $q ORDER BY rank LIMIT 50`.
  - 140 ms debounce on the input. Quotes input wholesale when it contains FTS-meaningful characters; otherwise passes through so users can still write `AI OR safety` style boolean queries.
  - Hides the static `#digest-list` while a query is active; shows results in `#search-results`. Empty query restores the list (progressive enhancement — no-JS readers see the digest list, JS readers get search overlay).
- `tools/export-site.mjs` updates:
  - `page()` gained a `withSearch` flag that injects `<script src="/js/search.js" defer>`. Only the index uses it; per-digest pages stay JS-free.
  - Rendered index now contains a `<form class="search">` with a disabled `#search-input` (search.js enables it on `DOMContentLoaded`) + `<div id="search-results" hidden>` + the existing digest list wrapped as `#digest-list`.
  - Stylesheet extended with rules for the input, the result list, the snippet `<mark>` tags, and empty/error states.
- New `tools/preview-site.mjs` + `npm run preview` — minimal `node:http` static server bound to `127.0.0.1:5858`, sets `application/wasm` for `.wasm`, and rejects path-traversal. Existed for one reason: `file://` URLs can't fetch the wasm (cross-origin), so you need a real HTTP server to test the search UI locally.

Smoke (server-side; the actual UI needs a browser):
- `npm run export` produces the full bundle: `index.html`, `digests/2026-05-20.html`, `style.css`, `js/search.js`, `vendor/sql-wasm.{js,wasm}`, `data/{search.db,index.json}`.
- `npm run preview` serves everything correctly with right content-types (`application/wasm` for the wasm, `application/javascript` for search.js, `application/octet-stream` for search.db — sql.js reads via arrayBuffer so MIME doesn't matter there).
- `node --check public/js/search.js` parses clean.
- Total `public/` bundle ≈ 800 KB, dominated by the wasm (660 KB).

Open / next:
- Browser smoke: open `http://127.0.0.1:5858/`, confirm: (1) search input enables after page load, (2) typing 'Codex' yields the 2026-05-20 digest with `<mark>Codex</mark>` highlighting, (3) boolean queries like `Anthropic OR Cloudflare` work, (4) empty input restores the digest list.
- Approve a second digest (tomorrow's content) and re-export — `search.db` row count goes 1 → 2; multi-row ranking with bm25 becomes meaningful.
- Indexer enhancements when we want more granular search: also index `summaries.body` rows alongside digest bodies (separate FTS table or a `kind` column). Cost is ~5x the current size per ADR 0003 estimate.
- Reconsider the bundled wasm vs. CDN tradeoff if total `public/` ever needs to drop below 1 MB (e.g., if we add images/screenshots).
