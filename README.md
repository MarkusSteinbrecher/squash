# squash

Daily news squasher for YouTube. Picks a set of channels (AI news to start), pulls the latest videos, fetches transcripts, and squashes them into one short daily digest. The digest publishes as a static site on GitHub Pages; channel curation and pulls happen on a private local dev server.

Two surfaces:

- **Admin (local-only):** Node dev server where the sponsor adds/removes channels, triggers a pull, and reviews the day's draft before publishing. Holds any API keys; never deployed.
- **Public (GitHub Pages):** static archive of approved daily digests. No JS that calls APIs, no secrets, no admin affordances.

YouTube transcript fetching reuses the lib already proven in [`rrrecipe`](../rrrecipe/) — same INNERTUBE-API approach, same normalized block format.

## Status

End-to-end terminal smoke is green (channel add → recent feed → transcript fetch → LLM summary → daily digest assembly → static export). Admin server + UI works. First digest published locally on 2026-05-19. See `session-log.md`, `design/architecture.md`, and `design/decisions/`.

## Quick start (local admin)

```sh
npm run dev                          # admin server at http://127.0.0.1:5757
# or, from the terminal:
npm run channel:add -- --input @aiexplained-official
npm run pipeline -- --hours 24       # pulls + transcribes + summarizes
npm run digest                       # assembles data/digests/<today>.draft.md
npm run digest -- --approve --date YYYY-MM-DD   # mark approved (immutable)
npm run export                       # render approved digests → public/
```

## Layout (planned)

```
src/             admin SPA + small Node backend (dev only)
tools/lib/       vendored YouTube transcript / channel helpers from rrrecipe
data/            channels.json, processed-video index, draft + approved digests (gitignored)
public/          GitHub Pages output (static HTML + CSS, generated from approved digests)
design/          architecture sketch + ADRs
session-log.md   per-session activity log
```

## Pointers

- **Operating manual for agents:** [`CLAUDE.md`](CLAUDE.md)
- **Architecture sketch:** [`design/architecture.md`](design/architecture.md)
- **Decisions:** [`design/decisions/`](design/decisions/)
- **Live state:** [`session-log.md`](session-log.md) and GitHub issues
- **Wiki page:** [`~/Code/HQ/wiki/projects/squash/`](../HQ/wiki/projects/squash/)
