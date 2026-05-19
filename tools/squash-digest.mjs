#!/usr/bin/env node
// CLI: assemble a draft daily digest from data/summaries/*.md into
// data/digests/<YYYY-MM-DD>.draft.md.
//
// Usage:
//   node tools/squash-digest.mjs                       # today, last 24h
//   node tools/squash-digest.mjs --date 2026-05-19
//   node tools/squash-digest.mjs --hours 48 --force
//   node tools/squash-digest.mjs --approve --date 2026-05-19

import { parseArgs } from "./lib/cli.mjs";
import { approveDigest, assembleDigest, listDigests } from "./lib/digest.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("Usage: node tools/squash-digest.mjs [--date YYYY-MM-DD] [--hours 24] [--mode by-channel|editorial] [--model sonnet] [--force] [--approve] [--list]");
  process.exit(0);
}

try {
  if (args.list) {
    const items = await listDigests();
    if (!items.length) { console.log("(no digests yet)"); process.exit(0); }
    for (const item of items) console.log(`${item.date}  ${item.status.padEnd(8)}  ${item.file}`);
    process.exit(0);
  }

  if (args.approve) {
    const result = await approveDigest(args.date);
    console.log(`approved → ${result.approvedPath}`);
    process.exit(0);
  }

  const mode = args.mode === "editorial" ? "editorial" : "by-channel";
  const result = await assembleDigest({
    date: args.date,
    hours: Number(args.hours ?? 24),
    force: Boolean(args.force),
    mode,
    model: args.model ?? "sonnet",
  });
  const meta = result.editorial ? ` (editor used ${result.editorial.used}, dropped ${result.editorial.dropped})` : "";
  console.log(`draft → ${result.draftPath}  [${result.mode}]  ${result.videoCount} videos / ${result.channelCount} channels${meta}`);
} catch (error) {
  console.error(`squash-digest failed: ${error.message}`);
  process.exit(1);
}
