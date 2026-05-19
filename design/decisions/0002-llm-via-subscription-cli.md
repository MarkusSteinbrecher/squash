# ADR 0002 — LLM access via subscription CLI, not API keys

- **Status:** accepted
- **Date:** 2026-05-19
- **Deciders:** sponsor
- **Supersedes / amends:** [`0001-mvp-scope.md`](0001-mvp-scope.md) §3 ("One LLM provider for now — TBD")

## Context

The MVP needs an LLM to produce per-video bullets and the daily squash. The sponsor already pays for Claude (Max plan) and ChatGPT. Spinning up API billing duplicates a subscription that's already capable of running the workload at squash's volume — a handful of summarizations per day for a few channels.

## Decision

Call subscription LLMs as subprocess CLIs, not via HTTP APIs.

Concretely, for the first cut:

- **Use the Claude Code CLI (`claude -p`)** as the summarizer. The CLI authenticates via the sponsor's already-installed OAuth session — no API key, no billing surface.
- Each summarization is a single `claude -p --model sonnet <prompt>` invocation, with the transcript piped on stdin or embedded in the prompt.
- Wrap the call behind a small adapter in `tools/lib/llm.mjs` so we can swap providers (Claude API, ChatGPT, local model) by changing one file.

## Why not API keys yet

- **No new billing surface.** Anthropic API costs accumulate per request; the Max subscription is a flat fee already paid.
- **Speed of iteration.** Zero setup — no key in `.env`, no rotation, no rate-limit surprises.
- **Subscription quotas suit MVP volume.** A few dozen summarizations a day is well under the Max usage envelope. If squash grows past that, an API key is a one-config change.

## Trade-offs accepted

- **CLI overhead per call.** `claude -p` spawns a Node process per invocation (~1–2s of warm-up). For ≤20 videos/day that's irrelevant; for thousands/day it's not.
- **No structured tool use / JSON-mode contracts.** The CLI returns plain text. We parse markdown bullets from stdout. Acceptable; the data is markdown anyway.
- **Subscription auth is single-machine.** When squash eventually runs scheduled (GitHub Actions, cron), it'll need an API key. That's a deliberate future ADR, not a now problem.
- **No streaming UI in the admin server today.** The CLI prints when done; the admin UI shows "summarizing…" then the finished bullets. Fine for an MVP.

## What this locks in for the MVP

- `tools/lib/llm.mjs` exposes `summarize({ system, prompt, model })` → `string`. Today it shells out to `claude -p`. Tomorrow it might do HTTPS.
- No `ANTHROPIC_API_KEY` in `.env.example`. The dev-server doesn't read one.
- Public bundle still ships zero LLM client code. The CLI lives in `tools/`, never imported by `src/admin/` browser code (the admin server's *Node side* invokes it).

## Revisit when

- Daily run volume passes ~100 summarizations and CLI spawn overhead starts to bite.
- We want scheduled runs from a server that doesn't have a Claude OAuth session.
- We want structured-output guarantees the plain-text CLI can't give.
