#!/usr/bin/env node
// Print the contents of data/channels.json in a compact human-readable form.

import { loadChannels } from "../lib/store.mjs";

const state = await loadChannels();
if (!state.channels.length) {
  console.log("(no channels yet — add one with tools/youtube/add-channel.mjs --input @handle)");
  process.exit(0);
}

for (const channel of state.channels) {
  const marker = channel.active === false ? "[inactive]" : "          ";
  console.log(`${marker} ${channel.channelId}  ${channel.handle ?? ""}  ${channel.title ?? ""}`);
}
console.log(`(${state.channels.length} channels, updated ${state.updatedAt ?? "—"})`);
