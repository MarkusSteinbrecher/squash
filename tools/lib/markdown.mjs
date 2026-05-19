// Tiny markdown → HTML converter, scoped to the shape of squash digests:
// H1/H2/H3 headings, paragraphs, bullet lists, inline [text](url) links.
// Deliberately minimal — no images, no code blocks, no blockquotes, no
// emphasis. If a digest ever needs them, expand here.

const ESCAPE = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPE[ch]);
}

function renderInline(text) {
  return escapeHtml(text).replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, label, href) => `<a href="${escapeHtml(href)}" rel="noopener">${label}</a>`,
  );
}

export function markdownToHtml(markdown) {
  const lines = String(markdown ?? "").split("\n");
  const out = [];
  let inList = false;
  let paragraph = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (inList) { out.push("</ul>"); inList = false; }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line) { flushParagraph(); closeList(); continue; }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      flushParagraph(); closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${renderInline(bullet[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line);
  }

  flushParagraph();
  closeList();
  return out.join("\n");
}

export function splitFrontmatter(raw) {
  const match = String(raw ?? "").match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: String(raw ?? "") };
  const frontmatter = {};
  for (const line of match[1].split("\n")) {
    const m = line.match(/^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/);
    if (!m) continue;
    let value = m[2];
    if (/^".*"$/.test(value)) {
      try { value = JSON.parse(value); } catch { /* leave raw */ }
    }
    frontmatter[m[1]] = value;
  }
  return { frontmatter, body: match[2] };
}
