// Daily-digest assembly. Reads per-video summaries from data/summaries/, groups
// them by channel, writes a draft markdown file at
// data/digests/<YYYY-MM-DD>.draft.md. Idempotent: re-running for the same day
// rewrites the draft. Approved files (without .draft.) are NEVER overwritten —
// once approved, a digest is immutable per CLAUDE.md.

import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { editorialDigest } from "./editorial.mjs";
import { paths } from "./paths.mjs";
import { listRecentSummaries, refreshDigestVideos, upsertDigestRow } from "./store.mjs";

export async function assembleDigest({ date, hours = 24, force = false, mode = "by-channel", model = "sonnet" } = {}) {
  const day = date ?? today();
  const since = new Date(Date.now() - hours * 3600 * 1000);
  const approvedPath = resolve(paths.digests, `${day}.md`);
  const draftPath = resolve(paths.digests, `${day}.draft.md`);

  const approvedExists = await fileExists(approvedPath);
  if (!force && approvedExists) {
    throw new Error(`Digest for ${day} is already approved at ${approvedPath}. Use --force to rebuild as a new draft (won't overwrite the approved file).`);
  }

  const summaries = await loadRecentSummaries(since);
  const generatedAt = new Date().toISOString();
  const grouped = groupByChannel(summaries);

  let body;
  let editorialMeta = null;
  if (mode === "editorial") {
    const result = await editorialDigest({ summaries, windowHours: hours, day, model });
    body = renderEditorialDigest({ day, hours, generatedAt, mode, model, editorial: result, grouped });
    editorialMeta = { used: result.used, dropped: result.dropped };
  } else {
    body = renderByChannelDigest({ day, hours, grouped, generatedAt, mode });
  }

  await mkdir(paths.digests, { recursive: true });
  await writeFile(draftPath, body);
  // Only mirror the draft into the DB if no approved version exists for this
  // date — the approved row is the canonical current state of the digest
  // (per ADR 0001 immutability rule), and re-rendering a draft alongside an
  // approved digest should not flip the DB row back to draft.
  if (!approvedExists) {
    await upsertDigestRow({ date: day, status: "draft", mode, digestPath: draftPath });
    await refreshDigestVideos(day, body);
  }
  return {
    day,
    draftPath,
    mode,
    videoCount: summaries.length,
    channelCount: Object.keys(grouped).length,
    ...(editorialMeta ? { editorial: editorialMeta } : {}),
  };
}

export async function approveDigest(date) {
  const day = date ?? today();
  const draftPath = resolve(paths.digests, `${day}.draft.md`);
  const approvedPath = resolve(paths.digests, `${day}.md`);

  if (await fileExists(approvedPath)) {
    throw new Error(`Digest for ${day} is already approved (immutable).`);
  }
  if (!(await fileExists(draftPath))) {
    throw new Error(`No draft at ${draftPath}. Build one with assembleDigest first.`);
  }

  const raw = await readFile(draftPath, "utf8");
  const approved = raw.replace(/^status: draft\b/m, "status: approved");
  await writeFile(approvedPath, approved);
  // Leave the draft on disk: it's a useful diff against approved content.

  const parsed = parseSummaryFile(approved);
  await upsertDigestRow({
    date: day,
    status: "approved",
    mode: parsed?.frontmatter?.mode ?? null,
    digestPath: approvedPath,
    approvedAt: new Date().toISOString(),
  });
  await refreshDigestVideos(day, parsed?.body ?? approved);
  return { day, approvedPath };
}

export async function listDigests() {
  try {
    const entries = await readdir(paths.digests);
    const items = [];
    for (const name of entries) {
      const match = name.match(/^(\d{4}-\d{2}-\d{2})(\.draft)?\.md$/);
      if (!match) continue;
      const [, date, draftMarker] = match;
      items.push({
        date,
        status: draftMarker ? "draft" : "approved",
        file: resolve(paths.digests, name),
      });
    }
    items.sort((a, b) => (a.date === b.date ? a.status.localeCompare(b.status) : b.date.localeCompare(a.date)));
    return items;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export async function readDigest(date, { prefer = "approved" } = {}) {
  const day = date ?? today();
  const approvedPath = resolve(paths.digests, `${day}.md`);
  const draftPath = resolve(paths.digests, `${day}.draft.md`);
  const order = prefer === "draft" ? [draftPath, approvedPath] : [approvedPath, draftPath];
  for (const path of order) {
    if (await fileExists(path)) {
      const raw = await readFile(path, "utf8");
      return { date: day, status: path === approvedPath ? "approved" : "draft", path, content: raw };
    }
  }
  return null;
}

export async function saveDraft(date, content) {
  const day = date ?? today();
  const approvedPath = resolve(paths.digests, `${day}.md`);
  if (await fileExists(approvedPath)) {
    throw new Error(`Digest for ${day} is already approved (immutable).`);
  }
  const draftPath = resolve(paths.digests, `${day}.draft.md`);
  await mkdir(paths.digests, { recursive: true });
  await writeFile(draftPath, content);

  // Sync the digest_videos table to whatever the user just saved — they may
  // have added or removed video references during the edit. The digests row
  // gets a touch-up too in case mode changed.
  const parsed = parseSummaryFile(content);
  await upsertDigestRow({
    date: day,
    status: "draft",
    mode: parsed?.frontmatter?.mode ?? null,
    digestPath: draftPath,
  });
  await refreshDigestVideos(day, parsed?.body ?? content);
  return { day, draftPath };
}

async function loadRecentSummaries(since) {
  // DB-backed since ADR 0003 Stage 1. The shape returned matches what the
  // renderers and editorial.mjs expect: { path, frontmatter, body } where
  // frontmatter has videoId, title, channel, channelId, url, publishedAt,
  // summarizedAt, model.
  const rows = await listRecentSummaries(since);
  return rows.map((r) => ({
    path: r.summaryPath,
    frontmatter: {
      videoId: r.videoId,
      title: r.title ?? null,
      channel: r.channelTitle ?? null,
      channelId: r.channelId,
      url: r.url ?? `https://www.youtube.com/watch?v=${r.videoId}`,
      publishedAt: r.publishedAt ?? null,
      summarizedAt: r.summarizedAt,
      model: r.model ?? null,
    },
    body: r.body,
  }));
}

function groupByChannel(summaries) {
  const grouped = {};
  for (const summary of summaries) {
    const channel = summary.frontmatter.channel ?? "(unknown channel)";
    grouped[channel] = grouped[channel] ?? [];
    grouped[channel].push(summary);
  }
  return grouped;
}

function renderByChannelDigest({ day, hours, grouped, generatedAt, mode }) {
  const channels = Object.keys(grouped).sort();
  const videoCount = channels.reduce((sum, key) => sum + grouped[key].length, 0);
  const channelCount = channels.length;

  const lines = [];
  pushFrontmatter(lines, { day, generatedAt, hours, videoCount, channelCount, mode });
  lines.push(`# Daily AI digest — ${day}`);
  lines.push("");

  if (!videoCount) {
    lines.push(`No new videos summarized in the last ${hours} hours.`);
    lines.push("");
    return lines.join("\n");
  }

  lines.push(`${videoCount} video${videoCount === 1 ? "" : "s"} across ${channelCount} channel${channelCount === 1 ? "" : "s"}.`);
  lines.push("");

  for (const channelName of channels) {
    lines.push(`## ${channelName}`);
    lines.push("");
    for (const summary of grouped[channelName]) {
      const title = summary.frontmatter.title ?? summary.frontmatter.videoId ?? "(untitled)";
      const url = summary.frontmatter.url ?? `https://www.youtube.com/watch?v=${summary.frontmatter.videoId}`;
      const publishedDate = summary.frontmatter.publishedAt
        ? String(summary.frontmatter.publishedAt).slice(0, 10)
        : null;
      lines.push(`### ${title}`);
      lines.push("");
      lines.push(summary.body.trim());
      lines.push("");
      lines.push(publishedDate
        ? `Published ${publishedDate} · [Watch on YouTube](${url})`
        : `[Watch on YouTube](${url})`);
      lines.push("");
    }
  }

  return lines.join("\n");
}

function renderEditorialDigest({ day, hours, generatedAt, mode, model, editorial, grouped }) {
  const channels = Object.keys(grouped).sort();
  const videoCount = channels.reduce((sum, key) => sum + grouped[key].length, 0);
  const channelCount = channels.length;

  const lines = [];
  pushFrontmatter(lines, {
    day, generatedAt, hours, videoCount, channelCount, mode,
    editorialModel: model,
    editorialUsed: editorial.used,
    editorialDropped: editorial.dropped,
  });
  lines.push(`# Daily AI digest — ${day}`);
  lines.push("");
  lines.push(`Edited from ${editorial.used} per-video ${editorial.used === 1 ? "summary" : "summaries"} across ${channelCount} channel${channelCount === 1 ? "" : "s"} (${editorial.dropped} dropped as not-news).`);
  lines.push("");
  lines.push(editorial.body.trim());
  lines.push("");

  if (videoCount) {
    lines.push("---");
    lines.push("");
    lines.push("## Sources (full list)");
    lines.push("");
    for (const channelName of channels) {
      for (const summary of grouped[channelName]) {
        const title = summary.frontmatter.title ?? summary.frontmatter.videoId ?? "(untitled)";
        const url = summary.frontmatter.url ?? `https://www.youtube.com/watch?v=${summary.frontmatter.videoId}`;
        const publishedDate = summary.frontmatter.publishedAt
          ? String(summary.frontmatter.publishedAt).slice(0, 10)
          : null;
        lines.push(`- ${channelName} — [${title}](${url})${publishedDate ? ` · ${publishedDate}` : ""}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

function pushFrontmatter(lines, fields) {
  lines.push("---");
  lines.push(`date: ${fields.day}`);
  lines.push(`status: draft`);
  lines.push(`generatedAt: ${fields.generatedAt}`);
  lines.push(`windowHours: ${fields.hours}`);
  lines.push(`mode: ${fields.mode}`);
  if (fields.editorialModel) lines.push(`editorialModel: ${fields.editorialModel}`);
  if (typeof fields.editorialUsed === "number") lines.push(`editorialUsed: ${fields.editorialUsed}`);
  if (typeof fields.editorialDropped === "number") lines.push(`editorialDropped: ${fields.editorialDropped}`);
  lines.push(`videoCount: ${fields.videoCount}`);
  lines.push(`channelCount: ${fields.channelCount}`);
  lines.push("---");
  lines.push("");
}

export function parseSummaryFile(raw) {
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return null;
  return { frontmatter: parseFrontmatter(match[1]), body: match[2] };
}

function parseFrontmatter(block) {
  const data = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/);
    if (!m) continue;
    let value = m[2];
    if (/^".*"$/.test(value)) {
      try { value = JSON.parse(value); } catch { /* leave raw */ }
    }
    data[m[1]] = value;
  }
  return data;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function fileExists(path) {
  try { await stat(path); return true; } catch { return false; }
}
