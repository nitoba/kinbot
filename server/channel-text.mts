// (#74) A bot's Markdown on its way to a chat app: cut into pieces the app takes, with what the app can't show said in
// plain words, then put in the app's own markup. Pure: no network, no state. Telegram's markup is its small HTML
// (`<b> <i> <s> <code> <pre> <a> <blockquote>`); WhatsApp's is its marks (`whatsappText`: `*bold*`, `_italic_`, ```` ``` ````).

/** What a reply held that a chat app can't show, said where it was. The link back to Kinbot is added by the caller. */
export type Unshown = "diagram" | "chart" | "table" | "image" | "card";

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)/u;
const DIAGRAM_LANGS = new Set(["mermaid", "plantuml", "dot", "graphviz", "d2"]);
const CHART_LANGS = new Set(["chart", "vega", "vega-lite", "echarts", "plotly"]);

/**
 * Replaces what a chat can't draw with a short line (`[A diagram: open it in Kinbot]`) and says what was replaced.
 * Ordinary code stays: a chat shows it in a monospace block. Tables stay too (rendered as monospace by `render`).
 */
export function withoutUnshown(markdown: string, words: Record<Unshown, string>): { text: string; unshown: Unshown[] } {
  const unshown = new Set<Unshown>();
  const out: string[] = [];
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const lang = fence[3]!.toLowerCase();
      const kind: Unshown | null = DIAGRAM_LANGS.has(lang) ? "diagram" : CHART_LANGS.has(lang) ? "chart" : null;
      if (kind) {
        let end = index + 1;
        while (end < lines.length && !lines[end]!.trim().startsWith(fence[2]!)) end++;
        unshown.add(kind);
        out.push(`_${words[kind]}_`);
        index = end;
        continue;
      }
      // An ordinary block is copied whole, so nothing inside it is read as an image or a table.
      out.push(line);
      let end = index + 1;
      while (end < lines.length && !lines[end]!.trim().startsWith(fence[2]!)) out.push(lines[end++]!);
      if (end < lines.length) out.push(lines[end]!);
      index = end;
      continue;
    }
    // An image is its words and its address: a chat doesn't fetch pictures from a bot's reply.
    const replaced = line.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu, (_all, alt: string, src: string) => {
      unshown.add("image");
      return src.startsWith("https://") ? `[${alt || words.image}](${src})` : `_${alt || words.image}_`;
    });
    out.push(replaced);
  }
  return { text: out.join("\n"), unshown: [...unshown] };
}

/**
 * Cuts Markdown into pieces of at most `max` characters: at a blank line when it can, else at a line, else mid-line.
 * A code block that has to be cut is closed at the end of one piece and opened again, with its language, in the next.
 */
export function splitMarkdown(markdown: string, max: number): string[] {
  const text = markdown.replace(/\r\n?/gu, "\n").trim();
  if (!text) return [];
  if (max < 40) throw new Error("max is too small");
  const pieces: string[] = [];
  let lines: string[] = [];
  let size = 0;
  /** The code block open at the end of `lines`. */
  let fence: { marker: string; lang: string } | null = null;
  const header = () => (fence ? fence.marker.length + fence.lang.length + 1 : 0);
  const flush = () => {
    const body = (fence ? [...lines, fence.marker] : lines).join("\n").trim();
    if (body) pieces.push(body);
    lines = fence ? [`${fence.marker}${fence.lang}`] : [];
    size = header();
  };
  const budget = () => max - (fence ? fence.marker.length + 1 : 0);
  for (let line of text.split("\n")) {
    // A blank line outside a block, once the piece is half full, is the place to cut.
    if (!fence && line.trim() === "" && size > max / 2) {
      flush();
      continue;
    }
    while (size + line.length + 1 > budget()) {
      if (size > header()) {
        flush();
        continue;
      }
      // One line longer than a whole piece: cut it at a space near the end, else anywhere.
      const left = Math.max(1, budget() - size - 1);
      const space = line.lastIndexOf(" ", left);
      const at = space > left / 2 ? space : left;
      lines.push(line.slice(0, at));
      size += at + 1;
      line = line.slice(at).trimStart();
      flush();
    }
    const found = FENCE.exec(line);
    if (found) {
      if (fence && line.trim().startsWith(fence.marker)) fence = null;
      else if (!fence) fence = { marker: found[2]!, lang: found[3] ?? "" };
    }
    lines.push(line);
    size += line.length + 1;
  }
  fence = null;
  flush();
  return pieces;
}

// ── Telegram's HTML ───────────────────────────────────────────────────────────────────────────────────────────────

export const escapeHtml = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
const escapeAttr = (text: string) => escapeHtml(text).replace(/"/gu, "&quot;");

/** Only links a person can open from a chat app; a `javascript:` or a file path stays as words. */
const safeHref = (href: string) => /^(https?:\/\/|tg:\/\/|mailto:)/iu.test(href);

/** The inline marks of one line, in Telegram's HTML. Code spans are taken out first, so nothing inside them is a mark. */
function inlineHtml(text: string): string {
  const codes: string[] = [];
  // The placeholders are private-use characters; a bot's own copies of them are dropped first.
  let line = text.replace(/[\uE000\uE001]/gu, "").replace(/`([^`\n]+)`/gu, (_all, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\uE000${codes.length - 1}\uE000`;
  });
  const links: string[] = [];
  line = line.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/gu, (all, label: string, href: string) => {
    if (!safeHref(href)) return all;
    links.push(`<a href="${escapeAttr(href)}">${escapeHtml(label)}</a>`);
    return `\uE001${links.length - 1}\uE001`;
  });
  line = escapeHtml(line)
    .replace(/\*\*([^*\n]+?)\*\*/gu, "<b>$1</b>")
    .replace(/__([^_\n]+?)__/gu, "<b>$1</b>")
    .replace(/~~([^~\n]+?)~~/gu, "<s>$1</s>")
    .replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\w)/gu, "$1<i>$2</i>")
    .replace(/(^|[^\w])_([^_\n]+?)_(?!\w)/gu, "$1<i>$2</i>");
  return line
    .replace(/\uE001(\d+)\uE001/gu, (_all, index: string) => links[Number(index)]!)
    .replace(/\uE000(\d+)\uE000/gu, (_all, index: string) => codes[Number(index)]!);
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/u;

/** A Markdown table as monospace columns: Telegram has no tables, and aligned text reads as one on a phone. */
function tableText(rows: string[]): string {
  const cells = rows
    .filter((row) => !TABLE_RULE.test(row))
    .map((row) =>
      row
        .trim()
        .replace(/^\||\|$/gu, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
  const widths: number[] = [];
  for (const row of cells) row.forEach((cell, index) => (widths[index] = Math.max(widths[index] ?? 0, cell.length)));
  return cells
    .map((row) =>
      row
        .map((cell, index) => cell.padEnd(widths[index]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** Markdown (one piece of `splitMarkdown`) in Telegram's HTML parse mode. */
export function telegramHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      let end = index + 1;
      while (end < lines.length && !lines[end]!.trim().startsWith(fence[2]!)) body.push(lines[end++]!);
      const lang = fence[3] ? ` class="language-${escapeAttr(fence[3])}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`);
      index = end;
      continue;
    }
    if (/^\s*\|.*\|\s*$/u.test(line) && TABLE_RULE.test(lines[index + 1] ?? "")) {
      const rows: string[] = [];
      let end = index;
      while (end < lines.length && /^\s*\|.*\|\s*$/u.test(lines[end]!)) rows.push(lines[end++]!);
      out.push(`<pre>${escapeHtml(tableText(rows))}</pre>`);
      index = end - 1;
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u.exec(line);
    if (heading) {
      out.push(`<b>${inlineHtml(heading[1]!)}</b>`);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/u.test(line)) {
      out.push("──────────");
      continue;
    }
    const quote = /^\s{0,3}>\s?(.*)$/u.exec(line);
    if (quote) {
      const body = [quote[1]!];
      while (index + 1 < lines.length && /^\s{0,3}>/u.test(lines[index + 1]!))
        body.push(lines[++index]!.replace(/^\s{0,3}>\s?/u, ""));
      out.push(`<blockquote>${body.map(inlineHtml).join("\n")}</blockquote>`);
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(?:\[( |x|X)\]\s+)?(.*)$/u.exec(line);
    if (bullet) {
      const depth = Math.min(3, Math.floor(bullet[1]!.length / 2));
      const mark = bullet[2] === undefined ? "•" : bullet[2] === " " ? "☐" : "☑";
      out.push(`${"  ".repeat(depth)}${mark} ${inlineHtml(bullet[3]!)}`);
      continue;
    }
    const numbered = /^(\s*)(\d{1,3})[.)]\s+(.*)$/u.exec(line);
    if (numbered) {
      out.push(
        `${"  ".repeat(Math.min(3, Math.floor(numbered[1]!.length / 2)))}${numbered[2]}. ${inlineHtml(numbered[3]!)}`,
      );
      continue;
    }
    out.push(inlineHtml(line));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

// ── WhatsApp's marks ──────────────────────────────────────────────────────────────────────────────────────────────

/** The inline marks of one line, as WhatsApp writes them: `*bold*`, `_italic_`, `~struck~`, `` `code` ``; a link as words. */
function inlineWhatsApp(text: string): string {
  const codes: string[] = [];
  let line = text.replace(/[]/gu, "").replace(/`([^`\n]+)`/gu, (_all, code: string) => {
    codes.push(`\`${code}\``);
    return `${codes.length - 1}`;
  });
  // WhatsApp makes a link of an address by itself; the label goes before it.
  line = line.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/gu, (all, label: string, href: string) =>
    safeHref(href) ? (label === href ? href : `${label} (${href})`) : all,
  );
  line = line
    .replace(/\*\*([^*\n]+?)\*\*/gu, "$1")
    .replace(/__([^_\n]+?)__/gu, "$1")
    .replace(/~~([^~\n]+?)~~/gu, "~$1~")
    .replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\w)/gu, "$1_$2_")
    .replace(//gu, "*");
  return line.replace(/(\d+)/gu, (_all, index: string) => codes[Number(index)]!);
}

/** Markdown (one piece of `splitMarkdown`) in WhatsApp's own marks: no HTML, a code block and a table in ``` ```. */
export function whatsappText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  const out: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      let end = index + 1;
      while (end < lines.length && !lines[end]!.trim().startsWith(fence[2]!)) body.push(lines[end++]!);
      out.push("```\n" + body.join("\n").replace(/```/gu, "`​``") + "\n```");
      index = end;
      continue;
    }
    if (/^\s*\|.*\|\s*$/u.test(line) && TABLE_RULE.test(lines[index + 1] ?? "")) {
      const rows: string[] = [];
      let end = index;
      while (end < lines.length && /^\s*\|.*\|\s*$/u.test(lines[end]!)) rows.push(lines[end++]!);
      out.push("```\n" + tableText(rows) + "\n```");
      index = end - 1;
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u.exec(line);
    if (heading) {
      out.push(`*${inlineWhatsApp(heading[1]!).replace(/\*/gu, "")}*`);
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/u.test(line)) {
      out.push("──────────");
      continue;
    }
    const quote = /^\s{0,3}>\s?(.*)$/u.exec(line);
    if (quote) {
      out.push(`> ${inlineWhatsApp(quote[1]!)}`);
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(?:\[( |x|X)\]\s+)?(.*)$/u.exec(line);
    if (bullet) {
      const depth = Math.min(3, Math.floor(bullet[1]!.length / 2));
      const mark = bullet[2] === undefined ? "•" : bullet[2] === " " ? "☐" : "☑";
      out.push(`${"  ".repeat(depth)}${mark} ${inlineWhatsApp(bullet[3]!)}`);
      continue;
    }
    const numbered = /^(\s*)(\d{1,3})[.)]\s+(.*)$/u.exec(line);
    if (numbered) {
      out.push(
        `${"  ".repeat(Math.min(3, Math.floor(numbered[1]!.length / 2)))}${numbered[2]}. ${inlineWhatsApp(numbered[3]!)}`,
      );
      continue;
    }
    out.push(inlineWhatsApp(line));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}
