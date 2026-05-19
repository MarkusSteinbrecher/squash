#!/usr/bin/env node
// Admin HTTP server for squash. Local-only — binds to 127.0.0.1 by default.
// No framework, no auth, no CORS. The browser SPA at src/admin/index.html
// talks to /api/* JSON endpoints below.
//
// Routes:
//   GET    /                          → admin/index.html
//   GET    /style.css                 → admin/style.css
//   GET    /app.js                    → admin/app.js
//   GET    /api/channels              → list channels
//   POST   /api/channels  {input}     → add channel by handle/UC/url
//   PATCH  /api/channels/:id {active} → toggle channel
//   DELETE /api/channels/:id          → remove channel
//   GET    /api/recent?hours=24       → recent videos from active channels (RSS)
//   POST   /api/pipeline  {hours,channelId?} → run pipeline (sync, returns report)
//   GET    /api/digests               → list digests on disk
//   GET    /api/digests/:date         → read digest (prefers draft when both exist)
//   POST   /api/digests               → assemble draft for today
//   POST   /api/digests/:date/approve → mark approved (immutable)
//   PUT    /api/digests/:date  {content} → save draft edits

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { paths, repoRoot } from "../../tools/lib/paths.mjs";
import { runPipeline } from "../../tools/lib/pipeline.mjs";
import {
  approveDigest,
  assembleDigest,
  listDigests,
  parseSummaryFile,
  readDigest,
  saveDraft,
} from "../../tools/lib/digest.mjs";
import {
  addChannel,
  loadChannels,
  removeChannel,
  saveChannels,
} from "../../tools/lib/store.mjs";
import {
  fetchChannelFeed,
  fetchChannelMeta,
  resolveChannelId,
} from "../../tools/lib/youtube-channel.mjs";

const PORT = Number(process.env.SQUASH_PORT ?? 5757);
const HOST = process.env.SQUASH_HOST ?? "127.0.0.1";
const STATIC_DIR = resolve(repoRoot, "src/admin");

const STATIC = {
  "/": { path: "index.html", type: "text/html; charset=utf-8" },
  "/style.css": { path: "style.css", type: "text/css; charset=utf-8" },
  "/app.js": { path: "app.js", type: "application/javascript; charset=utf-8" },
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
    if (req.method === "GET" && STATIC[url.pathname]) {
      const entry = STATIC[url.pathname];
      const body = await readFile(resolve(STATIC_DIR, entry.path));
      res.writeHead(200, { "content-type": entry.type, "cache-control": "no-store" });
      res.end(body);
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  } catch (error) {
    console.error("[squash-admin]", error);
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`squash admin → http://${HOST}:${PORT}`);
  console.log(`  data dir: ${paths.data}`);
});

async function handleApi(req, res, url) {
  const send = (status, body) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body, null, 2));
  };

  const matchChannel = url.pathname.match(/^\/api\/channels\/([A-Za-z0-9_-]+)$/);
  const matchDigest = url.pathname.match(/^\/api\/digests\/(\d{4}-\d{2}-\d{2})(?:\/(approve))?$/);

  if (req.method === "GET" && url.pathname === "/api/channels") {
    return send(200, await loadChannels());
  }
  if (req.method === "POST" && url.pathname === "/api/channels") {
    const body = await readJsonBody(req);
    const input = String(body?.input ?? "").trim();
    if (!input) return send(400, { error: "input required" });
    const channelId = await resolveChannelId(input);
    const meta = await fetchChannelMeta(channelId);
    const state = await addChannel({
      channelId, title: meta.title, handle: meta.handle, url: meta.url, input, active: true,
    });
    return send(200, state);
  }
  if (req.method === "PATCH" && matchChannel) {
    const body = await readJsonBody(req);
    const state = await loadChannels();
    const channel = state.channels.find((c) => c.channelId === matchChannel[1]);
    if (!channel) return send(404, { error: "channel not found" });
    if (typeof body?.active === "boolean") channel.active = body.active;
    channel.updatedAt = new Date().toISOString();
    await saveChannels(state);
    return send(200, state);
  }
  if (req.method === "DELETE" && matchChannel) {
    const state = await removeChannel(matchChannel[1]);
    return send(200, state);
  }

  if (req.method === "GET" && url.pathname === "/api/recent") {
    const hours = Number(url.searchParams.get("hours") ?? 48);
    const since = new Date(Date.now() - hours * 3600 * 1000);
    const state = await loadChannels();
    const videos = [];
    for (const channel of state.channels.filter((c) => c.active !== false)) {
      try {
        const feed = await fetchChannelFeed(channel.channelId);
        for (const entry of feed.entries) {
          if (entry.publishedAt && new Date(entry.publishedAt) < since) continue;
          videos.push({ channelId: channel.channelId, channelTitle: channel.title ?? feed.channelTitle, ...entry });
        }
      } catch (error) {
        videos.push({ channelId: channel.channelId, channelTitle: channel.title, error: error.message });
      }
    }
    videos.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    return send(200, { hours, videos });
  }

  if (req.method === "POST" && url.pathname === "/api/pipeline") {
    const body = await readJsonBody(req);
    const hours = Number(body?.hours ?? 24);
    const channelId = body?.channelId || undefined;
    const report = await runPipeline({ hours, channelId });
    return send(200, report);
  }

  if (req.method === "GET" && url.pathname === "/api/digests") {
    return send(200, { digests: await listDigests() });
  }
  if (req.method === "GET" && matchDigest && !matchDigest[2]) {
    const date = matchDigest[1];
    const prefer = url.searchParams.get("prefer") === "approved" ? "approved" : "draft";
    const digest = await readDigest(date, { prefer });
    if (!digest) return send(404, { error: `no digest for ${date}` });
    return send(200, digest);
  }
  if (req.method === "POST" && url.pathname === "/api/digests") {
    const body = await readJsonBody(req);
    const result = await assembleDigest({
      date: body?.date,
      hours: Number(body?.hours ?? 24),
      force: Boolean(body?.force),
      mode: body?.mode === "editorial" ? "editorial" : "by-channel",
      model: body?.model ?? "sonnet",
    });
    return send(200, result);
  }
  if (req.method === "POST" && matchDigest && matchDigest[2] === "approve") {
    const result = await approveDigest(matchDigest[1]);
    return send(200, result);
  }
  if (req.method === "PUT" && matchDigest && !matchDigest[2]) {
    const body = await readJsonBody(req);
    const result = await saveDraft(matchDigest[1], String(body?.content ?? ""));
    return send(200, result);
  }

  return send(404, { error: `no route for ${req.method} ${url.pathname}` });
}

function readJsonBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk.toString("utf8"); if (raw.length > 1_000_000) rejectPromise(new Error("body too large")); });
    req.on("end", () => {
      if (!raw) return resolvePromise(null);
      try { resolvePromise(JSON.parse(raw)); } catch { rejectPromise(new Error("invalid JSON body")); }
    });
    req.on("error", rejectPromise);
  });
}

// Silence the unused-import linter for things only the API uses indirectly.
void parseSummaryFile;
