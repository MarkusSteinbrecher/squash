// Tiny JSON-on-disk store for channels and the processed-video index.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { paths } from "./paths.mjs";

const DEFAULTS = {
  channels: { channels: [], updatedAt: null },
  processed: { videos: {}, updatedAt: null },
};

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return structuredClone(fallback);
    throw error;
  }
}

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

export async function loadChannels() {
  return readJson(paths.channels, DEFAULTS.channels);
}

export async function saveChannels(value) {
  await writeJson(paths.channels, { ...value, updatedAt: new Date().toISOString() });
}

export async function loadProcessed() {
  return readJson(paths.processed, DEFAULTS.processed);
}

export async function saveProcessed(value) {
  await writeJson(paths.processed, { ...value, updatedAt: new Date().toISOString() });
}

export async function addChannel(entry) {
  const state = await loadChannels();
  const existing = state.channels.find((c) => c.channelId === entry.channelId);
  if (existing) {
    Object.assign(existing, entry, { updatedAt: new Date().toISOString() });
  } else {
    state.channels.push({
      ...entry,
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      active: entry.active ?? true,
    });
  }
  await saveChannels(state);
  return state;
}

export async function removeChannel(channelId) {
  const state = await loadChannels();
  const before = state.channels.length;
  state.channels = state.channels.filter((c) => c.channelId !== channelId);
  if (state.channels.length !== before) await saveChannels(state);
  return state;
}

export async function markVideoProcessed(videoId, patch) {
  const state = await loadProcessed();
  state.videos[videoId] = { ...(state.videos[videoId] ?? {}), ...patch };
  await saveProcessed(state);
  return state.videos[videoId];
}
