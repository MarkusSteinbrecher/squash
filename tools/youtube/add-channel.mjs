#!/usr/bin/env node
// Add a channel to data/channels.json. Resolves @handle or vanity URL to a
// canonical UC… channelId, fetches the channel title, marks it active.
//
// Usage:
//   node tools/youtube/add-channel.mjs --input "@aiexplained-official"
//   node tools/youtube/add-channel.mjs --input "https://www.youtube.com/@TwoMinutePapers"
//   node tools/youtube/add-channel.mjs --input "UCbfYPyITQ-7l4upoX8nvctg"

import { parseArgs } from "../lib/cli.mjs";
import { addChannel } from "../lib/store.mjs";
import { fetchChannelMeta, resolveChannelId } from "../lib/youtube-channel.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help || (!args.input && args._.length === 0)) {
  console.log("Usage: node tools/youtube/add-channel.mjs --input <@handle|UC…|channel-url>");
  process.exit(args.help ? 0 : 2);
}

const input = args.input ?? args._[0];

try {
  const channelId = await resolveChannelId(input);
  const meta = await fetchChannelMeta(channelId);
  const state = await addChannel({
    channelId,
    title: meta.title,
    handle: meta.handle,
    url: meta.url,
    input,
    active: true,
  });
  console.log(JSON.stringify({ added: { channelId, title: meta.title, handle: meta.handle }, total: state.channels.length }, null, 2));
} catch (error) {
  console.error(`add-channel failed: ${error.message}`);
  process.exit(1);
}
