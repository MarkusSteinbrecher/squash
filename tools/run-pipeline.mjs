#!/usr/bin/env node
// CLI wrapper around tools/lib/pipeline.mjs: pull, transcribe, and summarize
// all videos from active channels in the last N hours.
//
// Usage:
//   node tools/run-pipeline.mjs                # last 24h, all active channels
//   node tools/run-pipeline.mjs --hours 48
//   node tools/run-pipeline.mjs --channel UC… --hours 168
//   node tools/run-pipeline.mjs --json         # machine-readable report

import { parseArgs } from "./lib/cli.mjs";
import { runPipeline } from "./lib/pipeline.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("Usage: node tools/run-pipeline.mjs [--hours 24] [--channel UC…] [--model sonnet] [--no-summary] [--json]");
  process.exit(0);
}

const hours = Number(args.hours ?? 24);
const channelId = args.channel ?? undefined;
const model = args.model ?? "sonnet";
const skipSummary = Boolean(args.noSummary);

const report = await runPipeline({
  hours,
  channelId,
  model,
  skipSummary,
  onEvent: args.json ? undefined : (event) => printEvent(event),
});

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const elapsed = (new Date(report.finishedAt) - new Date(report.startedAt)) / 1000;
  if (skipSummary) {
    const ok = report.videos.filter((v) => v.transcript && !v.transcriptError).length;
    const failed = report.videos.length - ok;
    console.log(`\n${ok} transcripts (${failed} failed) across ${report.channels.length} channels in ${elapsed}s. Summarization skipped.`);
  } else {
    const ok = report.videos.filter((v) => v.summary && !v.summaryError).length;
    const failed = report.videos.length - ok;
    console.log(`\n${ok} summarized, ${failed} failed across ${report.channels.length} channels in ${elapsed}s.`);
  }
}

function printEvent(event) {
  if (event.kind === "channel:start") console.error(`▸ ${event.channel.title ?? event.channel.channelId}`);
  if (event.kind === "channel:feed") console.error(`  ${event.count} recent video(s) in window`);
  if (event.kind === "video:start") console.error(`  · ${event.video.videoId} ${event.video.title?.slice(0, 60) ?? ""}`);
  if (event.kind === "video:transcript") console.error(`    transcript ${event.transcript.cached ? "(cached)" : `${event.transcript.blocks} blocks`}`);
  if (event.kind === "video:summary") console.error(`    summary ${event.summary.cached ? "(cached)" : "ok"}`);
  if (event.kind === "video:error") console.error(`    ! ${event.stage}: ${event.message}`);
  if (event.kind === "channel:error") console.error(`  ! ${event.message}`);
}
