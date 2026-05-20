// End-to-end pipeline for one window: list active channels → pull recent
// videos via RSS → fetch transcripts (cached, idempotent) → summarize new ones
// via the subscription LLM. Returns a structured report the admin server can
// render and the CLI can JSON-stringify.
//
// Side effects: writes to data/transcripts, data/summaries, data/processed.json.
// Does NOT assemble the digest — that's squash-digest.mjs / assembleDigest().

import { mkdir, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { summarize } from "./llm.mjs";
import { paths } from "./paths.mjs";
import { loadChannels, loadProcessed, markVideoProcessed, recordSummary } from "./store.mjs";
import { normalizeTranscriptSegments, transcriptBlocksToText } from "./transcripts.mjs";
import { fetchChannelFeed } from "./youtube-channel.mjs";
import { fetchYouTubeTranscript } from "./youtube-transcript.mjs";

const SYSTEM_PROMPT = `
You summarize a single YouTube video's transcript for a daily news digest.
Audience: a busy reader who wants the news, not the vibes.
Output rules:
- Markdown only. No preamble. No closing remarks.
- 3 to 5 bullets. Each bullet is one sentence, max ~25 words.
- Lead with the concrete claim, name, or number. Not "the video discusses".
- Skip filler, sponsor reads, channel branding, "smash like and subscribe".
- If the video is not news (it's a tutorial, opinion piece, reaction, vlog),
  output a single bullet: "Not news: <one-line description>." Nothing else.
- Use plain text. No emoji, no bold, no headings.
`.trim();

export async function runPipeline({ hours = 24, channelId, languages = ["en"], model = "sonnet", skipSummary = false, onEvent } = {}) {
  const emit = (event) => { try { onEvent?.(event); } catch { /* ignore */ } };

  const startedAt = new Date().toISOString();
  const since = new Date(Date.now() - hours * 3600 * 1000);
  const channelsState = await loadChannels();
  const channels = channelsState.channels.filter((c) =>
    channelId ? c.channelId === channelId : c.active !== false,
  );
  if (!channels.length) {
    return { startedAt, finishedAt: new Date().toISOString(), hours, channels: [], videos: [], errors: [{ scope: "channels", message: "no active channels" }] };
  }

  const report = { startedAt, finishedAt: null, hours, since: since.toISOString(), channels: [], videos: [], errors: [] };
  const processed = await loadProcessed();

  for (const channel of channels) {
    emit({ kind: "channel:start", channel });
    const channelReport = { channelId: channel.channelId, title: channel.title, videos: [] };
    try {
      const feed = await fetchChannelFeed(channel.channelId);
      const recent = feed.entries.filter((entry) =>
        entry.publishedAt ? new Date(entry.publishedAt) >= since : true,
      );
      emit({ kind: "channel:feed", channel, count: recent.length });

      for (const entry of recent) {
        const videoStatus = { videoId: entry.videoId, title: entry.title, publishedAt: entry.publishedAt, url: entry.url };
        emit({ kind: "video:start", channel, video: entry });

        try {
          videoStatus.transcript = await ensureTranscript({
            videoId: entry.videoId,
            channelId: channel.channelId,
            title: entry.title,
            url: entry.url,
            publishedAt: entry.publishedAt,
            languages,
          });
          emit({ kind: "video:transcript", channel, video: entry, transcript: videoStatus.transcript });
        } catch (error) {
          videoStatus.transcriptError = error.message;
          await markVideoProcessed(entry.videoId, {
            channelId: channel.channelId,
            title: entry.title,
            url: entry.url,
            publishedAt: entry.publishedAt,
            transcriptError: error.message,
            transcriptOk: false,
          });
          emit({ kind: "video:error", channel, video: entry, stage: "transcript", message: error.message });
          channelReport.videos.push(videoStatus);
          report.videos.push({ ...videoStatus, channelId: channel.channelId });
          continue;
        }

        if (!skipSummary) {
          try {
            videoStatus.summary = await ensureSummary({
              videoId: entry.videoId,
              title: entry.title,
              channel: channel.title ?? feed.channelTitle ?? channel.channelId,
              channelId: channel.channelId,
              publishedAt: entry.publishedAt,
              model,
            });
            emit({ kind: "video:summary", channel, video: entry, summary: videoStatus.summary });
          } catch (error) {
            videoStatus.summaryError = error.message;
            await markVideoProcessed(entry.videoId, {
              channelId: channel.channelId,
              summaryError: error.message,
              summaryOk: false,
            });
            emit({ kind: "video:error", channel, video: entry, stage: "summary", message: error.message });
          }
        }

        channelReport.videos.push(videoStatus);
        report.videos.push({ ...videoStatus, channelId: channel.channelId });
      }
    } catch (error) {
      channelReport.error = error.message;
      report.errors.push({ scope: "channel", channelId: channel.channelId, message: error.message });
      emit({ kind: "channel:error", channel, message: error.message });
    }
    report.channels.push(channelReport);
    emit({ kind: "channel:done", channel, summary: channelReport });
  }

  report.finishedAt = new Date().toISOString();
  return report;
}

async function ensureTranscript({ videoId, channelId, title, url, publishedAt, languages }) {
  const outPath = resolve(paths.transcripts, `${videoId}.json`);
  if (await fileExists(outPath)) {
    // Already cached on disk — still record the row so a fresh DB picks it up.
    await markVideoProcessed(videoId, { channelId, title, url, publishedAt, transcriptOk: true });
    return { videoId, path: outPath, cached: true };
  }
  const fetched = await fetchYouTubeTranscript(videoId, languages);
  const blocks = normalizeTranscriptSegments(fetched.segments);
  const text = transcriptBlocksToText(blocks);
  const now = new Date().toISOString();
  const payload = {
    schemaVersion: 1,
    videoId,
    fetchedAt: now,
    language: fetched.language,
    languageCode: fetched.languageCode,
    isGenerated: fetched.isGenerated,
    segmentCount: fetched.segments.length,
    blockCount: blocks.length,
    blocks,
    text,
    warning: fetched.warning,
  };
  await mkdir(paths.transcripts, { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  await markVideoProcessed(videoId, {
    channelId, title, url, publishedAt,
    transcriptFetchedAt: now, transcriptOk: true,
  });
  return { videoId, path: outPath, cached: false, blocks: blocks.length, language: fetched.language };
}

async function ensureSummary({ videoId, title, channel, channelId, publishedAt, model }) {
  const outPath = resolve(paths.summaries, `${videoId}.md`);
  if (await fileExists(outPath)) {
    return { videoId, path: outPath, cached: true };
  }
  const transcriptPath = resolve(paths.transcripts, `${videoId}.json`);
  const transcript = JSON.parse(await (await import("node:fs/promises")).readFile(transcriptPath, "utf8"));

  const userPrompt = [
    `Channel: ${channel}`,
    `Title: ${title}`,
    `Video URL: https://www.youtube.com/watch?v=${videoId}`,
    `Published: ${publishedAt ?? "unknown"}`,
    `Language: ${transcript.language ?? transcript.languageCode ?? "unknown"}`,
    ``,
    `Transcript:`,
    transcript.text,
  ].join("\n");

  const body = await summarize({ system: SYSTEM_PROMPT, prompt: userPrompt, model });

  const now = new Date().toISOString();
  const markdown = [
    `---`,
    `videoId: ${videoId}`,
    `title: ${JSON.stringify(String(title ?? ""))}`,
    `channel: ${JSON.stringify(String(channel ?? ""))}`,
    ...(channelId ? [`channelId: ${channelId}`] : []),
    `url: https://www.youtube.com/watch?v=${videoId}`,
    ...(publishedAt ? [`publishedAt: ${publishedAt}`] : []),
    `summarizedAt: ${now}`,
    `model: ${model}`,
    `transcriptLanguage: ${transcript.language ?? transcript.languageCode ?? "unknown"}`,
    `---`,
    ``,
    body.trim(),
    ``,
  ].join("\n");

  await mkdir(paths.summaries, { recursive: true });
  await writeFile(outPath, markdown);
  await recordSummary({
    videoId,
    channelId,
    channelTitle: channel,
    title,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    publishedAt,
    body,
    model,
    summarizedAt: now,
    summaryPath: outPath,
  });
  return { videoId, path: outPath, cached: false, bodyLength: body.length };
}

async function fileExists(path) {
  try { await stat(path); return true; } catch { return false; }
}
