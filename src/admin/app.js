// Tiny vanilla-JS controller for the squash admin SPA.
// No framework, no bundler. Talks to /api/* on the same origin.

const $ = (sel) => document.querySelector(sel);

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(body.error ?? `HTTP ${response.status}`);
  }
  return response.json();
}

function logLine(text) {
  const el = $("#pipeline-output");
  el.textContent += `${text}\n`;
  el.scrollTop = el.scrollHeight;
}

function clearLog() { $("#pipeline-output").textContent = ""; }

async function loadChannels() {
  const list = $("#channel-list");
  list.innerHTML = '<li class="muted">loading…</li>';
  try {
    const state = await api("/api/channels");
    if (!state.channels.length) {
      list.innerHTML = '<li class="muted">no channels yet — add one above</li>';
      return;
    }
    list.innerHTML = "";
    for (const channel of state.channels) {
      const li = document.createElement("li");
      if (channel.active === false) li.classList.add("muted");
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = `${channel.title ?? channel.channelId}${channel.handle ? ` · ${channel.handle}` : ""}`;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = channel.channelId;
      const actions = document.createElement("span");
      actions.className = "actions";

      const toggle = document.createElement("button");
      toggle.textContent = channel.active === false ? "Enable" : "Disable";
      toggle.addEventListener("click", async () => {
        try { await api(`/api/channels/${channel.channelId}`, { method: "PATCH", body: { active: !(channel.active !== false) } }); await loadChannels(); }
        catch (err) { alert(err.message); }
      });

      const remove = document.createElement("button");
      remove.textContent = "Remove";
      remove.className = "danger";
      remove.addEventListener("click", async () => {
        if (!confirm(`Remove ${channel.title ?? channel.channelId}?`)) return;
        try { await api(`/api/channels/${channel.channelId}`, { method: "DELETE" }); await loadChannels(); }
        catch (err) { alert(err.message); }
      });

      actions.append(toggle, remove);
      li.append(title, meta, actions);
      list.appendChild(li);
    }
  } catch (error) {
    list.innerHTML = `<li class="muted">failed: ${error.message}</li>`;
  }
}

async function addChannel(event) {
  event.preventDefault();
  const input = $("#channel-input").value.trim();
  if (!input) return;
  const button = event.submitter ?? event.target.querySelector("button");
  button.disabled = true;
  try {
    await api("/api/channels", { method: "POST", body: { input } });
    $("#channel-input").value = "";
    await loadChannels();
  } catch (error) {
    alert(`add-channel failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

async function showRecent() {
  const hours = Number($("#pipeline-hours").value || 24);
  clearLog();
  logLine(`Fetching recent videos (last ${hours}h) — no transcript pulls.`);
  try {
    const data = await api(`/api/recent?hours=${hours}`);
    if (!data.videos.length) {
      logLine(`(no videos in the last ${hours}h across active channels)`);
      return;
    }
    for (const video of data.videos) {
      if (video.error) { logLine(`! ${video.channelTitle ?? video.channelId}: ${video.error}`); continue; }
      logLine(`${video.publishedAt ?? "—"}  ${video.videoId}  ${video.channelTitle ?? ""}  ${video.title}`);
    }
    logLine(`(${data.videos.length} videos)`);
  } catch (error) {
    logLine(`failed: ${error.message}`);
  }
}

async function runPipeline(event) {
  event.preventDefault();
  const hours = Number($("#pipeline-hours").value || 24);
  const button = $("#pipeline-run");
  button.disabled = true;
  clearLog();
  logLine(`Running pipeline for last ${hours}h…`);
  try {
    const report = await api("/api/pipeline", { method: "POST", body: { hours } });
    for (const channel of report.channels) {
      logLine(`▸ ${channel.title ?? channel.channelId}`);
      if (channel.error) { logLine(`  ! ${channel.error}`); continue; }
      if (!channel.videos.length) { logLine(`  (no videos in window)`); continue; }
      for (const video of channel.videos) {
        logLine(`  · ${video.videoId} ${(video.title ?? "").slice(0, 70)}`);
        if (video.transcript) {
          logLine(`    transcript ${video.transcript.cached ? "(cached)" : `${video.transcript.blocks} blocks`}`);
        }
        if (video.transcriptError) logLine(`    ! transcript: ${video.transcriptError}`);
        if (video.summary) logLine(`    summary ${video.summary.cached ? "(cached)" : "ok"}`);
        if (video.summaryError) logLine(`    ! summary: ${video.summaryError}`);
      }
    }
    const ok = report.videos.filter((v) => v.summary && !v.summaryError).length;
    const elapsed = ((new Date(report.finishedAt) - new Date(report.startedAt)) / 1000).toFixed(1);
    logLine(`\n${ok}/${report.videos.length} summarized in ${elapsed}s.`);
    await loadDigests();
  } catch (error) {
    logLine(`pipeline failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

async function loadDigests() {
  const list = $("#digest-list");
  list.innerHTML = '<li class="muted">loading…</li>';
  try {
    const { digests } = await api("/api/digests");
    if (!digests.length) { list.innerHTML = '<li class="muted">no digests yet</li>'; return; }
    list.innerHTML = "";
    for (const digest of digests) {
      const li = document.createElement("li");
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = digest.date;
      const meta = document.createElement("span");
      meta.className = `status ${digest.status}`;
      meta.textContent = digest.status;
      const open = document.createElement("button");
      open.textContent = "Open";
      open.addEventListener("click", () => openDigest(digest.date, digest.status));
      const actions = document.createElement("span");
      actions.className = "actions";
      actions.appendChild(open);
      li.append(title, meta, actions);
      list.appendChild(li);
    }
  } catch (error) {
    list.innerHTML = `<li class="muted">failed: ${error.message}</li>`;
  }
}

async function assembleDigest(event) {
  event.preventDefault();
  const date = $("#digest-date").value || undefined;
  const hours = Number($("#digest-hours").value || 24);
  const mode = $("#digest-mode").value || "by-channel";
  const force = $("#digest-force").checked;
  const button = event.submitter ?? event.target.querySelector("button");
  button.disabled = true;
  try {
    const result = await api("/api/digests", { method: "POST", body: { date, hours, force, mode } });
    await loadDigests();
    await openDigest(result.day, "draft");
  } catch (error) {
    alert(`assemble failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

async function openDigest(date, preferStatus) {
  const prefer = preferStatus === "approved" ? "approved" : "draft";
  try {
    const digest = await api(`/api/digests/${date}?prefer=${prefer}`);
    $("#digest-view").hidden = false;
    $("#digest-title").textContent = `Digest — ${digest.date}`;
    const statusEl = $("#digest-status");
    statusEl.className = `status ${digest.status}`;
    statusEl.textContent = digest.status;
    $("#digest-content").value = digest.content;
    $("#digest-content").disabled = digest.status === "approved";
    $("#digest-save").disabled = digest.status === "approved";
    $("#digest-approve").disabled = digest.status === "approved";
    $("#digest-view").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#digest-view").dataset.date = date;
  } catch (error) {
    alert(`open failed: ${error.message}`);
  }
}

async function saveDigest() {
  const date = $("#digest-view").dataset.date;
  if (!date) return;
  try {
    await api(`/api/digests/${date}`, { method: "PUT", body: { content: $("#digest-content").value } });
    await loadDigests();
  } catch (error) {
    alert(`save failed: ${error.message}`);
  }
}

async function approveCurrentDigest() {
  const date = $("#digest-view").dataset.date;
  if (!date) return;
  if (!confirm(`Approve digest for ${date}? Approved digests are immutable.`)) return;
  try {
    // Save current edits first.
    await api(`/api/digests/${date}`, { method: "PUT", body: { content: $("#digest-content").value } });
    await api(`/api/digests/${date}/approve`, { method: "POST" });
    await loadDigests();
    await openDigest(date, "approved");
  } catch (error) {
    alert(`approve failed: ${error.message}`);
  }
}

function bind() {
  $("#add-channel-form").addEventListener("submit", addChannel);
  $("#pipeline-form").addEventListener("submit", runPipeline);
  $("#pipeline-recent").addEventListener("click", showRecent);
  $("#assemble-form").addEventListener("submit", assembleDigest);
  $("#digest-save").addEventListener("click", saveDigest);
  $("#digest-approve").addEventListener("click", approveCurrentDigest);
  $("#digest-close").addEventListener("click", () => { $("#digest-view").hidden = true; });
  $("#digest-date").value = new Date().toISOString().slice(0, 10);
  loadChannels();
  loadDigests();
}

document.addEventListener("DOMContentLoaded", bind);
