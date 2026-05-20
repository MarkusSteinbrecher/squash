// Browser-side full-text search across approved digests.
// Loads sql.js lazily on first query, opens public/data/search.db read-only,
// runs FTS5 MATCH against the digests_fts table. No backend, no fetch to any
// origin other than this site's own /data + /vendor.
//
// Wire-up: this file is loaded with `defer`; on DOMContentLoaded it binds a
// debounced input handler to #search-input, renders results into #search-results,
// and hides the static digest list (#digest-list) while a query is active.

(() => {
  const DEBOUNCE_MS = 140;
  const MAX_RESULTS = 50;

  let SQL = null;          // initSqlJs return
  let db = null;           // opened Database
  let loading = null;      // promise while we're initializing

  function $(id) { return document.getElementById(id); }

  async function loadScriptOnce(src) {
    if (document.querySelector(`script[data-loaded="${src}"]`)) return;
    return new Promise((resolveScript, rejectScript) => {
      const s = document.createElement("script");
      s.src = src;
      s.dataset.loaded = src;
      s.onload = () => resolveScript();
      s.onerror = () => rejectScript(new Error(`failed to load ${src}`));
      document.head.appendChild(s);
    });
  }

  async function ensureDb() {
    if (db) return db;
    if (loading) return loading;
    loading = (async () => {
      await loadScriptOnce("/vendor/sql-wasm.js");
      SQL = await window.initSqlJs({ locateFile: (file) => `/vendor/${file}` });
      const response = await fetch("/data/search.db");
      if (!response.ok) throw new Error(`fetch /data/search.db: ${response.status}`);
      const buffer = await response.arrayBuffer();
      db = new SQL.Database(new Uint8Array(buffer));
      return db;
    })();
    try {
      return await loading;
    } finally {
      // Keep `loading` so concurrent callers race onto the same promise; clear
      // only if it threw, so a retry can try again.
      if (!db) loading = null;
    }
  }

  function ftsExpression(input) {
    // The user types free text. Wrap tokens in quotes so SQLite's FTS5
    // tokenizer treats hyphens, dots, etc. as literal characters and not
    // operators. Tokens with FTS-meaningful chars are quoted; bare words are
    // left alone (so 'AI OR safety' still works as a boolean expression).
    const trimmed = String(input).trim();
    if (!trimmed) return "";
    if (/[":()*+\-^]/.test(trimmed)) {
      // Quote the whole input — treat as a phrase / safe input.
      return `"${trimmed.replace(/"/g, '""')}"`;
    }
    return trimmed;
  }

  async function runSearch(query) {
    const expr = ftsExpression(query);
    if (!expr) return [];

    const conn = await ensureDb();
    const stmt = conn.prepare(`
      SELECT
        date,
        snippet(digests_fts, 1, '<mark>', '</mark>', '…', 18) AS snippet,
        bm25(digests_fts) AS rank
      FROM digests_fts
      WHERE digests_fts MATCH $q
      ORDER BY rank
      LIMIT $limit
    `);
    try {
      stmt.bind({ $q: expr, $limit: MAX_RESULTS });
      const out = [];
      while (stmt.step()) out.push(stmt.getAsObject());
      return out;
    } finally {
      stmt.free();
    }
  }

  function renderResults(query, rows) {
    const results = $("search-results");
    const digestList = $("digest-list");
    if (!results) return;

    if (!query.trim()) {
      results.innerHTML = "";
      results.hidden = true;
      if (digestList) digestList.hidden = false;
      return;
    }

    if (!rows.length) {
      results.innerHTML = `<p class="search-empty">No matches for <em>${escapeHtml(query)}</em>.</p>`;
      results.hidden = false;
      if (digestList) digestList.hidden = true;
      return;
    }

    const items = rows.map((r) => `
      <li>
        <a class="result-date" href="/digests/${escapeHtml(r.date)}.html">${escapeHtml(r.date)}</a>
        <span class="result-snippet">${r.snippet ?? ""}</span>
      </li>
    `).join("");
    results.innerHTML = `
      <p class="search-summary">${rows.length} match${rows.length === 1 ? "" : "es"} for <em>${escapeHtml(query)}</em>.</p>
      <ul class="search-list">${items}</ul>
    `;
    results.hidden = false;
    if (digestList) digestList.hidden = true;
  }

  function renderError(query, message) {
    const results = $("search-results");
    if (!results) return;
    results.innerHTML = `<p class="search-error">Search failed: ${escapeHtml(message)}</p>`;
    results.hidden = false;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; fn(...args); }, ms);
    };
  }

  document.addEventListener("DOMContentLoaded", () => {
    const input = $("search-input");
    if (!input) return;

    const handle = debounce(async (value) => {
      try {
        const rows = await runSearch(value);
        renderResults(value, rows);
      } catch (error) {
        // FTS5 throws on malformed queries — show the error rather than
        // failing silently. Common cause: partial input like an open quote.
        renderError(value, error.message);
      }
    }, DEBOUNCE_MS);

    input.addEventListener("input", (event) => handle(event.target.value));
    input.disabled = false;
    input.placeholder = "Search approved digests…";
  });
})();
