#!/usr/bin/env node
// Tiny static-file server for public/. Use it to open the rendered archive
// in a browser — `file://` URLs can't fetch the search.db / wasm with
// cross-origin restrictions, so we need a real HTTP server.
//
// Usage:
//   npm run preview                       # binds to 127.0.0.1:5858
//   SQUASH_PREVIEW_PORT=8080 npm run preview
//
// Local-only, like the admin server: binds to loopback, no auth, no CORS.

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";
import { paths } from "./lib/paths.mjs";

const PORT = Number(process.env.SQUASH_PREVIEW_PORT ?? 5858);
const HOST = process.env.SQUASH_PREVIEW_HOST ?? "127.0.0.1";
const ROOT = paths.publicSite;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".mjs":  "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".txt":  "text/plain; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith("/")) pathname += "index.html";

    // Resolve under ROOT and reject anything that escapes (path traversal).
    const resolved = normalize(resolve(ROOT, `.${pathname}`));
    if (!resolved.startsWith(ROOT + sep) && resolved !== ROOT) {
      res.writeHead(403); res.end("forbidden"); return;
    }

    const info = await stat(resolved).catch(() => null);
    if (!info || info.isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(`not found: ${pathname}`);
      return;
    }

    const type = MIME[extname(resolved).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      "content-length": info.size,
      "cache-control": "no-store",
    });
    createReadStream(resolved).pipe(res);
  } catch (error) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(`error: ${error.message}`);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`squash preview → http://${HOST}:${PORT}`);
  console.log(`  serving: ${ROOT}`);
});
