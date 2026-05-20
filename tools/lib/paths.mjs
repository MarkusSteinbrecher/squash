// Where squash keeps its on-disk state. Centralized so CLIs and the admin
// server share one source of truth.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const paths = {
  data: resolve(repoRoot, "data"),
  channels: resolve(repoRoot, "data/channels.json"),
  processed: resolve(repoRoot, "data/processed.json"),
  transcripts: resolve(repoRoot, "data/transcripts"),
  summaries: resolve(repoRoot, "data/summaries"),
  digests: resolve(repoRoot, "data/digests"),
  db: resolve(repoRoot, "data/squash.db"),
  migrations: resolve(repoRoot, "tools/lib/db/migrations"),
  publicSite: resolve(repoRoot, "public"),
  publicData: resolve(repoRoot, "public/data"),
  publicSearchDb: resolve(repoRoot, "public/data/search.db"),
  publicIndexJson: resolve(repoRoot, "public/data/index.json"),
};
