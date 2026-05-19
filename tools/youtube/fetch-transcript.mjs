#!/usr/bin/env node
// Fetch a YouTube video's transcript via the public player API and cache it
// under data/transcripts/<videoId>.json. Idempotent: if the file already exists,
// re-fetch is skipped unless --force is passed.
//
// Usage:
//   node tools/youtube/fetch-transcript.mjs --video SzECOCrCSWg
//   node tools/youtube/fetch-transcript.mjs --video SzECOCrCSWg --languages en,de --force

import { mkdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "../lib/cli.mjs";
import { paths } from "../lib/paths.mjs";
import { markVideoProcessed } from "../lib/store.mjs";
import { normalizeTranscriptSegments, transcriptBlocksToText } from "../lib/transcripts.mjs";
import { fetchYouTubeTranscript } from "../lib/youtube-transcript.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.video) {
  console.log("Usage: node tools/youtube/fetch-transcript.mjs --video <videoId> [--languages en,de] [--force]");
  process.exit(args.help ? 0 : 2);
}

const videoId = String(args.video);
const languages = String(args.languages ?? "en")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const outPath = resolve(paths.transcripts, `${videoId}.json`);
const exists = await fileExists(outPath);
if (exists && !args.force) {
  console.log(`(cached) ${outPath}`);
  process.exit(0);
}

try {
  console.error(`Fetching transcript for ${videoId} (languages: ${languages.join(", ")})…`);
  const result = await fetchYouTubeTranscript(videoId, languages);
  const blocks = normalizeTranscriptSegments(result.segments);
  const text = transcriptBlocksToText(blocks);
  const now = new Date().toISOString();
  const payload = {
    schemaVersion: 1,
    videoId,
    fetchedAt: now,
    language: result.language,
    languageCode: result.languageCode,
    isGenerated: result.isGenerated,
    segmentCount: result.segments.length,
    blockCount: blocks.length,
    blocks,
    text,
    warning: result.warning,
  };
  await mkdir(paths.transcripts, { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  await markVideoProcessed(videoId, { transcriptFetchedAt: now, transcriptOk: true });
  console.log(JSON.stringify({ videoId, blocks: blocks.length, language: result.language, path: outPath }, null, 2));
} catch (error) {
  await markVideoProcessed(videoId, { transcriptError: error.message, transcriptOk: false });
  console.error(`fetch-transcript failed: ${error.message}`);
  process.exit(1);
}

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
