#!/usr/bin/env node
// Copy sql.js's browser-side dist files into public/vendor/ so the static
// archive can run FTS queries client-side without a CDN fetch. Re-run
// whenever the sql.js dev-dependency version bumps:
//
//   npm install --save-dev sql.js@latest
//   node tools/vendor-sql.mjs
//
// The vendored files live at public/vendor/sql-wasm.{js,wasm} and are
// committed alongside the rest of the static bundle (per CLAUDE.md's
// "public/ is committed" rule + ADR 0003's bundle-budget carve-out).

import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { paths, repoRoot } from "./lib/paths.mjs";

const sqlPkg = JSON.parse(await readFile(resolve(repoRoot, "node_modules/sql.js/package.json"), "utf8"));
const distDir = resolve(repoRoot, "node_modules/sql.js/dist");

const targets = ["sql-wasm.js", "sql-wasm.wasm"];
const outDir = resolve(paths.publicSite, "vendor");
await mkdir(outDir, { recursive: true });

for (const name of targets) {
  const src = resolve(distDir, name);
  const dst = resolve(outDir, name);
  await copyFile(src, dst);
  const size = (await stat(dst)).size;
  console.log(`  ${name.padEnd(16)} ${(size / 1024).toFixed(1)} KB`);
}
console.log(`vendored sql.js@${sqlPkg.version} → ${outDir}`);
