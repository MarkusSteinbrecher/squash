// Channel resolution + recent-video listing via YouTube's public surfaces.
// Deliberately avoids the YouTube Data API: no key, no quota, no billing.
//
// Approach:
//   - Handle (@something) or vanity URL → fetch the channel HTML page, scrape
//     the canonical channelId (UCxxxxxxxx).
//   - channelId → fetch the public RSS feed at
//     https://www.youtube.com/feeds/videos.xml?channel_id=UCxxx — returns the
//     last 15 uploads with id, title, author, published timestamp.
//
// Limits: only the last 15 uploads are reachable this way. That's plenty for a
// daily news squash; if we ever need deeper history, we'll wire the official
// API behind an opt-in env var.

const HEADERS = {
  "accept-language": "en-US,en;q=0.9",
  "user-agent": "Mozilla/5.0 squash-local-dev/0.1",
};

export async function resolveChannelId(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) throw new Error("Channel input is empty.");

  if (/^UC[a-zA-Z0-9_-]{20,}$/.test(trimmed)) return trimmed;

  const url = channelLookupUrl(trimmed);
  const response = await fetch(url, { headers: HEADERS, redirect: "follow" });
  if (!response.ok) throw new Error(`Channel lookup failed (${response.status}) for ${trimmed}`);
  const html = await response.text();

  const match =
    html.match(/"channelId":"(UC[a-zA-Z0-9_-]{20,})"/)?.[1] ??
    html.match(/<meta\s+itemprop="identifier"\s+content="(UC[a-zA-Z0-9_-]{20,})"/)?.[1] ??
    html.match(/"externalId":"(UC[a-zA-Z0-9_-]{20,})"/)?.[1];
  if (!match) throw new Error(`Could not find canonical channelId on ${url}`);
  return match;
}

export async function fetchChannelMeta(channelId) {
  const url = `https://www.youtube.com/channel/${encodeURIComponent(channelId)}`;
  const response = await fetch(url, { headers: HEADERS, redirect: "follow" });
  if (!response.ok) throw new Error(`Channel page fetch failed (${response.status}) for ${channelId}`);
  const html = await response.text();
  return {
    channelId,
    title: html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/)?.[1] ?? channelId,
    handle: html.match(/"canonicalBaseUrl":"\/(@[^"]+)"/)?.[1] ?? null,
    url: `https://www.youtube.com/channel/${channelId}`,
  };
}

export async function fetchChannelFeed(channelId) {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const response = await fetch(url, { headers: HEADERS });
  if (!response.ok) throw new Error(`Channel feed fetch failed (${response.status}) for ${channelId}`);
  const xml = await response.text();
  return parseChannelFeed(xml);
}

export function parseChannelFeed(xml) {
  const channelTitle =
    xml.match(/<title>([^<]+)<\/title>/)?.[1] ?? null;
  const channelId =
    xml.match(/<yt:channelId>([^<]+)<\/yt:channelId>/)?.[1] ?? null;
  const author =
    xml.match(/<author>\s*<name>([^<]+)<\/name>/)?.[1] ?? null;

  const entries = [];
  const entryPattern = /<entry>([\s\S]*?)<\/entry>/g;
  let entryMatch;
  while ((entryMatch = entryPattern.exec(xml))) {
    const block = entryMatch[1];
    const videoId = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
    if (!videoId) continue;
    entries.push({
      videoId,
      title: decodeXmlEntities(block.match(/<title>([^<]+)<\/title>/)?.[1] ?? ""),
      url: `https://www.youtube.com/watch?v=${videoId}`,
      publishedAt: block.match(/<published>([^<]+)<\/published>/)?.[1] ?? null,
      updatedAt: block.match(/<updated>([^<]+)<\/updated>/)?.[1] ?? null,
      author: decodeXmlEntities(block.match(/<author>\s*<name>([^<]+)<\/name>/)?.[1] ?? author ?? ""),
    });
  }
  return { channelId, channelTitle: decodeXmlEntities(channelTitle ?? author ?? ""), entries };
}

function channelLookupUrl(input) {
  if (input.startsWith("http://") || input.startsWith("https://")) return input;
  if (input.startsWith("@")) return `https://www.youtube.com/${input}`;
  if (input.startsWith("UC")) return `https://www.youtube.com/channel/${input}`;
  return `https://www.youtube.com/@${input}`;
}

function decodeXmlEntities(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}
