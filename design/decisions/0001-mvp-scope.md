# ADR 0001 — MVP scope

- **Status:** accepted
- **Date:** 2026-05-19
- **Deciders:** sponsor

## Context

squash is a new project. The sponsor's brief is intentionally loose: "gather news from YouTube videos (on AI to start with) on a daily basis and create a summary"; admin on a dev server; output on a public GitHub Pages site. The scope risk is doing too much before a single digest has gone end-to-end.

## Decision

The MVP is the smallest thing that produces one real daily digest from one curated set of channels, with a human in the loop for approval. Specifically:

1. **One sponsor, one machine.** No multi-user, no auth on the admin server. Trust the loopback interface.
2. **One topic seed.** AI news. Channels added by hand through the admin UI. No auto-discovery.
3. **One LLM provider** for now (TBD in ADR 0002). Cheap per-video summarization, one daily squash call.
4. **Markdown-first.** Per-video summaries and the daily digest are markdown. The public site renders them to static HTML at export time. No client-side rendering.
5. **Human approves every digest before publication.** No silent auto-publish until we trust the pipeline.
6. **Reuse rrrecipe's YouTube transcript fetcher** via vendoring with a lift-date header — not a live dependency, not a fork.
7. **Plain JSON-on-disk for state.** No SQLite, no remote DB. If we outgrow this, that's the day we add one.

## What's deliberately out of scope

- Authentication on the public site
- Email/RSS distribution
- Topic clustering, ranking, scoring — the digest is per-day flat
- Cross-day deduplication beyond `processed.json`
- iOS/Android, native apps
- Scheduled runs / GitHub Actions cron — the first cut runs manually from the admin UI

## Consequences

- **Fast first digest.** We can probably get one published within a small number of sessions.
- **No automation lock-in.** Because the human approves every digest, the publication path stays simple and the LLM cost stays bounded.
- **Vendoring overhead.** When rrrecipe's transcript lib improves, we have to re-lift. Acceptable cost given the alternative (a live workspace dep across two unrelated repos).
- **Single-machine state.** Channel list lives only on the admin laptop. If we lose that file, we lose the curation. Mitigation: `data/channels.json` should be backed up out-of-band; consider committing it once it stabilizes.
