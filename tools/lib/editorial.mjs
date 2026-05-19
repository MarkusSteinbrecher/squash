// Editorial pass: collapse N per-video summaries into a single human-readable
// daily digest organized by story (not by channel). One LLM call, with all
// surviving per-video summaries as input.
//
// "Surviving" = body does not start with "Not news:" (the per-video prompt
// instructs the summarizer to use that prefix for tutorial / vlog / review
// content). Filtering happens here so the per-video layer can stay liberal.

import { summarize } from "./llm.mjs";

const SYSTEM_PROMPT = `
You are the editor of a daily AI-news digest. You receive per-video bullet
summaries from multiple YouTube channels covering the AI space. Your job is to
identify the genuinely newsworthy stories in the window and write them up
concisely for a reader who wants the news, not the vibes.

Output rules:
- Identify between 3 and 7 distinct stories. If fewer than 3 newsworthy stories
  exist, output exactly the line "No major AI news in the window." and stop.
- A story is a real event, release, claim, or shift — not a vibe ("AI is
  booming"), not a tutorial, not a personal opinion.
- Merge multiple channels' coverage of the same story into one entry. The same
  product launch covered by three channels is ONE story, not three.
- Order stories by importance (scale of impact x novelty x how many independent
  channels covered it). Most important first.
- For each story, emit exactly this shape:
    ## <one-sentence headline, declarative, leading with the concrete fact>
    - <bullet of substance: claim, number, name — not adjectives>
    - <bullet>
    - <bullet>
    - (2 to 4 bullets total)
    Sources: <Channel A>, <Channel B>
- "Sources:" must list ONLY channels that materially covered that story in their
  per-video summary. Don't pad.
- Drop anything tagged "Not news:" in the input. Drop singletons that are just
  one channel's reaction to nothing concrete.
- No preamble, no closing remarks, no meta-commentary. The output begins with
  the first "##" headline (or with the no-news sentence).
- Markdown only. No emoji, no bold, no italics, no horizontal rules. Headings
  and bullets only.
`.trim();

export async function editorialDigest({ summaries, windowHours, day, model = "sonnet" } = {}) {
  if (!summaries?.length) {
    return { body: "No major AI news in the window.\n", used: 0, dropped: 0, model };
  }

  const surviving = summaries.filter((s) => !isNotNews(s.body));
  const dropped = summaries.length - surviving.length;
  if (!surviving.length) {
    return { body: "No major AI news in the window.\n", used: 0, dropped, model };
  }

  const userPrompt = buildEditorPrompt({ summaries: surviving, windowHours, day });
  const body = await summarize({ system: SYSTEM_PROMPT, prompt: userPrompt, model });
  return { body: body.trim() + "\n", used: surviving.length, dropped, model };
}

function isNotNews(body) {
  const firstLine = String(body ?? "").trim().split(/\r?\n/, 1)[0] ?? "";
  // Per-video prompt asks for a leading "- " bullet, but the LLM sometimes
  // produces a plain line. Accept either, plus any indent before the marker.
  return /^[\s>]*[-*]?\s*Not news\b/i.test(firstLine);
}

function buildEditorPrompt({ summaries, windowHours, day }) {
  const lines = [];
  lines.push(`Window: last ${windowHours} hours, anchored on ${day}.`);
  const channelCount = new Set(summaries.map((s) => s.frontmatter.channel)).size;
  lines.push(`Inputs: ${summaries.length} per-video summaries from ${channelCount} channel${channelCount === 1 ? "" : "s"}.`);
  lines.push("");
  lines.push("Each input is a <summary> block. The bullets inside come from the per-video summarizer; trust them as a faithful compression of the source video.");
  lines.push("");

  for (const summary of summaries) {
    const fm = summary.frontmatter ?? {};
    const attrs = [
      `id="${escapeAttr(fm.videoId ?? "")}"`,
      `channel="${escapeAttr(fm.channel ?? "")}"`,
      `title="${escapeAttr(fm.title ?? "")}"`,
      fm.publishedAt ? `published="${escapeAttr(String(fm.publishedAt).slice(0, 10))}"` : null,
    ].filter(Boolean).join(" ");
    lines.push(`<summary ${attrs}>`);
    lines.push(summary.body.trim());
    lines.push(`</summary>`);
    lines.push("");
  }

  lines.push("Now write the digest body following the rules in the system prompt. Begin with the first `##` headline.");
  return lines.join("\n");
}

function escapeAttr(value) {
  return String(value).replace(/"/g, "'");
}
