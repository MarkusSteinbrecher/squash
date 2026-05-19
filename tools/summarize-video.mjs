#!/usr/bin/env node
// Read a cached transcript at data/transcripts/<videoId>.json, run it through
// the LLM adapter, write data/summaries/<videoId>.md.
//
// Usage:
//   node tools/summarize-video.mjs --video SzECOCrCSWg
//   node tools/summarize-video.mjs --video SzECOCrCSWg --force
//
// If --title / --channel are passed, they go into the prompt context.
// Otherwise we fall back to the channels-store + recent feed lookup is skipped:
// the caller (run-pipeline) is the place to thread metadata in.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "./lib/cli.mjs";
import { summarize } from "./lib/llm.mjs";
import { paths } from "./lib/paths.mjs";
import { markVideoProcessed } from "./lib/store.mjs";

const SYSTEM_PROMPT = `
You summarize a single YouTube video's transcript for a daily news digest.
Audience: a busy reader who wants the news, not the vibes.
Output rules:
- Markdown only. No preamble. No closing remarks.
- 3 to 5 bullets. Each bullet is one sentence, max ~25 words.
- Lead with the concrete claim, name, or number. Not "the video discusses".
- Skip filler, sponsor reads, channel branding, "smash like and subscribe".
- If the video is not news (it's a tutorial, opinion piece, reaction, vlog),
  output a single bullet: "Not news: <one-line description>." Nothing else.
- Use plain text. No emoji, no bold, no headings.
`.trim();

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.video) {
  console.log("Usage: node tools/summarize-video.mjs --video <videoId> [--title T] [--channel C] [--published-at ISO] [--model sonnet] [--force]");
  process.exit(args.help ? 0 : 2);
}

const videoId = String(args.video);
const transcriptPath = resolve(paths.transcripts, `${videoId}.json`);
const outPath = resolve(paths.summaries, `${videoId}.md`);

if (await fileExists(outPath) && !args.force) {
  console.log(`(cached) ${outPath}`);
  process.exit(0);
}

let transcript;
try {
  transcript = JSON.parse(await readFile(transcriptPath, "utf8"));
} catch (error) {
  if (error.code === "ENOENT") {
    console.error(`No transcript at ${transcriptPath}. Run fetch-transcript first.`);
    process.exit(2);
  }
  throw error;
}

const title = args.title ?? `Video ${videoId}`;
const channel = args.channel ?? "(unknown channel)";
const publishedAt = args.publishedAt ?? null;
const model = args.model ?? "sonnet";

const userPrompt = [
  `Channel: ${channel}`,
  `Title: ${title}`,
  `Video URL: https://www.youtube.com/watch?v=${videoId}`,
  `Published: ${publishedAt ?? "unknown"}`,
  `Language: ${transcript.language ?? transcript.languageCode ?? "unknown"}`,
  ``,
  `Transcript:`,
  transcript.text,
].join("\n");

try {
  console.error(`Summarizing ${videoId} (${transcript.blockCount ?? "?"} blocks) via claude -p --model ${model}…`);
  const body = await summarize({ system: SYSTEM_PROMPT, prompt: userPrompt, model });

  const now = new Date().toISOString();
  const markdown = [
    `---`,
    `videoId: ${videoId}`,
    `title: ${jsonEscape(title)}`,
    `channel: ${jsonEscape(channel)}`,
    `url: https://www.youtube.com/watch?v=${videoId}`,
    ...(publishedAt ? [`publishedAt: ${publishedAt}`] : []),
    `summarizedAt: ${now}`,
    `model: ${model}`,
    `transcriptLanguage: ${transcript.language ?? transcript.languageCode ?? "unknown"}`,
    `---`,
    ``,
    body.trim(),
    ``,
  ].join("\n");

  await mkdir(paths.summaries, { recursive: true });
  await writeFile(outPath, markdown);
  await markVideoProcessed(videoId, { summarizedAt: now, publishedAt, summaryOk: true });
  console.log(outPath);
} catch (error) {
  await markVideoProcessed(videoId, { summaryError: error.message, summaryOk: false });
  console.error(`summarize-video failed: ${error.message}`);
  process.exit(1);
}

async function fileExists(path) {
  try { await stat(path); return true; } catch { return false; }
}

function jsonEscape(value) {
  return JSON.stringify(String(value ?? ""));
}
