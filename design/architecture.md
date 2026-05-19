# squash — architecture sketch

> Status: pre-implementation. Captures the intent so the first PR has a target to aim at. Expect this to be rewritten once we have one digest end-to-end.

## Goal

Pull recent videos from a curated set of YouTube channels, summarize each, and squash them into a single short daily digest. Curation and publication are deliberately decoupled: the sponsor curates locally on a dev server; only the *approved* daily digest reaches the public site.

## Two surfaces

```
┌─────────────────────────┐         ┌────────────────────────┐
│  Admin (local-only)     │         │  Public (GH Pages)     │
│  npm run dev            │         │  static HTML + CSS     │
│                         │         │                        │
│  - Manage channels      │         │  - Daily digest archive│
│  - Trigger pulls        │ approve │  - No JS that calls    │
│  - Review draft digest  │ ──────► │    APIs                │
│  - Holds API keys       │ publish │  - No secrets, no admin│
│  - Reads/writes data/   │         │  - Built from data/    │
└─────────────────────────┘         └────────────────────────┘
```

The two surfaces share the repo but never share code that holds a key. Anything that calls YouTube or the LLM lives behind the dev server.

## Engine pipeline

```
channels.json
    │
    ▼
[expand-channel]   ──► list of recent videoIds per channel (last 24h window)
    │
    ▼
[filter processed] ──► drop videos already in processed.json
    │
    ▼
[fetch-transcript] ──► data/transcripts/<videoId>.json (cached, idempotent)
    │
    ▼
[summarize video]  ──► per-video bullets via LLM
    │
    ▼
[squash digest]    ──► one daily markdown digest, draft state
    │
    ▼   admin reviews + approves in UI
    ▼
[export]           ──► public/digests/YYYY-MM-DD.html + index update
```

Each stage is a single-purpose Node script under `tools/`, callable from the admin server *and* from a future cron/GitHub Action.

## Data layout

```
data/
├── channels.json              [{ id, handle, title, addedAt, active }]
├── processed.json             { videoId: { fetchedAt, channelId, includedIn } }
├── transcripts/<videoId>.json normalized blocks (rrrecipe shape)
├── summaries/<videoId>.md     per-video squash, LLM output, cached
└── digests/
    ├── YYYY-MM-DD.draft.md    pre-approval, edited by admin
    └── YYYY-MM-DD.md          approved, immutable, source for export
```

All of `data/` is gitignored except a small fixtures folder used for tests.

## YouTube reuse from rrrecipe

Vendored (with a header comment naming the lift date) into `tools/lib/`:

- `youtube-transcript.mjs` — INNERTUBE-API caption track fetcher
- `transcripts.mjs` — segment → block normalizer

And into `tools/youtube/`:

- `expand-channel.mjs` — channel handle/ID → recent video list
- `fetch-transcript.mjs` — CLI wrapper, writes the cached transcript files

When rrrecipe improves its lib, we re-lift deliberately. No live symlink: squash and rrrecipe ship to different audiences.

## Publication

GitHub Pages serves `public/` from `main`. The export step writes:

- `public/index.html` — newest digest + archive list
- `public/digests/YYYY-MM-DD.html` — one page per approved digest
- `public/style.css` — single stylesheet

No client-side JS in the MVP. The static archive should still be readable in 10 years.

## Out of scope for MVP

- Authentication on the public site (it's just a static archive)
- Multi-user admin (single sponsor only)
- Topic clustering across channels (digest is per-day flat, not themed)
- Native apps, RSS feeds, email digests — all come later if at all
- Cron / GitHub Action publication — first cut runs the pipeline manually from the admin UI

## Open questions

- **LLM provider.** OpenRouter (any model) vs Anthropic direct vs local. Will be decided in ADR 0002 once we have one transcript through the pipeline and know the prompt shape.
- **How "AI news" is bounded.** Channel curation is the only filter today. May want a per-video relevance check later.
- **Daily window timezone.** Pick one (probably Europe/Berlin) and pin it in code; don't pretend to be timezone-aware.
