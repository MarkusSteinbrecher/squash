#!/usr/bin/env node
// List recent videos for the active channels via the public RSS feed.
// Optionally filter by age (default: last 48 hours).
//
// Usage:
//   node tools/youtube/list-recent.mjs                 # all active channels, last 48h
//   node tools/youtube/list-recent.mjs --hours 24
//   node tools/youtube/list-recent.mjs --channel UC…   # single channel
//   node tools/youtube/list-recent.mjs --json          # machine-readable

import { parseArgs } from "../lib/cli.mjs";
import { loadChannels } from "../lib/store.mjs";
import { fetchChannelFeed } from "../lib/youtube-channel.mjs";

const args = parseArgs(process.argv.slice(2));
const hours = Number(args.hours ?? 48);
const since = new Date(Date.now() - hours * 3600 * 1000);

const state = await loadChannels();
const channels = state.channels.filter((c) =>
  args.channel ? c.channelId === args.channel : c.active !== false,
);

if (!channels.length) {
  console.error("No matching channels. Add one with tools/youtube/add-channel.mjs.");
  process.exit(1);
}

const results = [];
for (const channel of channels) {
  try {
    const feed = await fetchChannelFeed(channel.channelId);
    const recent = feed.entries.filter((entry) =>
      entry.publishedAt ? new Date(entry.publishedAt) >= since : true,
    );
    for (const entry of recent) {
      results.push({
        channelId: channel.channelId,
        channelTitle: channel.title ?? feed.channelTitle,
        ...entry,
      });
    }
  } catch (error) {
    console.error(`! ${channel.channelId} (${channel.title ?? ""}): ${error.message}`);
  }
}

results.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));

if (args.json) {
  console.log(JSON.stringify({ sinceHours: hours, count: results.length, videos: results }, null, 2));
} else {
  for (const video of results) {
    console.log(`${video.publishedAt ?? "—"}  ${video.videoId}  ${video.channelTitle ?? ""}  ${video.title}`);
  }
  console.log(`(${results.length} videos in the last ${hours}h across ${channels.length} channels)`);
}
