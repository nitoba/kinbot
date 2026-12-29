// (#302) Which links of a reply get a card, and the cards themselves, asked of the gateway (which fetches behind its guard).
// A reply's code is never read for links, nor are its images; at most three cards, in the order the reply names them.
import { useEffect, useState } from "react";
import { looksSecret } from "../../../../shared/link-secret.mts";

export type LinkPreview = { url: string; site: string; title: string; description: string; image: boolean };

export const MAX_PREVIEWS = 3;

/** Text with its code blocks and inline code taken out: a URL in a command is not a link the person will open. */
const withoutCode = (text: string) =>
  text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*|$)/gm, " ")
    .replace(/`+[^`\n]*`+/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ");

/** A bare URL ends before the punctuation of the sentence around it; a ")" only belongs to it when it opened one. */
function trimBare(url: string) {
  let end = url.replace(/[.,;:!?'"’”»]+$/, "");
  while (end.endsWith(")") && (end.match(/\(/g)?.length ?? 0) < (end.match(/\)/g)?.length ?? 0))
    end = end.slice(0, -1).replace(/[.,;:!?'"’”»]+$/, "");
  return end;
}

/** The http(s) links of a reply worth a card: markdown links, <autolinks> and bare URLs, each once, at most three. */
export function previewLinks(text: string, skip: (url: string) => boolean = () => false): string[] {
  const found: { at: number; url: string }[] = [];
  const body = withoutCode(text);
  for (const match of body.matchAll(/\[[^\]]*\]\(\s*<?(https?:\/\/[^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/gi))
    found.push({ at: match.index, url: match[1]! });
  for (const match of body.matchAll(/<(https?:\/\/[^\s>]+)>/gi)) found.push({ at: match.index, url: match[1]! });
  const plain = body.replace(/\[[^\]]*\]\([^)]*\)|<https?:\/\/[^\s>]+>/gi, (whole) => " ".repeat(whole.length));
  for (const match of plain.matchAll(/https?:\/\/[^\s<>"'`]+/gi))
    found.push({ at: match.index, url: trimBare(match[0]) });
  const seen = new Set<string>();
  const links: string[] = [];
  for (const { url } of found.toSorted((a, b) => a.at - b.at)) {
    let normal: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      normal = parsed.href;
    } catch {
      continue;
    }
    // A link with a token in it is never fetched without a click (shared/link-secret.mts): it stays a plain link.
    if (seen.has(normal) || skip(normal) || looksSecret(normal)) continue;
    seen.add(normal);
    links.push(normal);
    if (links.length === MAX_PREVIEWS) break;
  }
  return links;
}

const previews = new Map<string, Promise<LinkPreview | null>>();

/** One request per link for the page's life; a failure is remembered too (the gateway keeps its own cache). */
export function loadPreview(url: string): Promise<LinkPreview | null> {
  let job = previews.get(url);
  if (!job) {
    // Asked once the message is on the page: one with many links isn't late for it.
    job = new Promise<void>((go) => setTimeout(go))
      .then(() =>
        fetch(`/api/link-preview?url=${encodeURIComponent(url)}`, { headers: { accept: "application/json" } }),
      )
      .then((response) => (response.ok ? (response.json() as Promise<LinkPreview>) : null))
      .then((preview) => (preview && typeof preview.title === "string" ? preview : null))
      .catch(() => {
        previews.delete(url); // offline: try again next time it is drawn
        return null;
      });
    previews.set(url, job);
  }
  return job;
}

/** Previews were turned off or on: what the page remembers is from the other setting. */
export const forgetPreviews = () => previews.clear();

export const previewImageUrl = (url: string) => `/api/link-preview/image?url=${encodeURIComponent(url)}`;

/** "loading" until the gateway answers, then the card or "none". */
export function useLinkPreview(url: string): LinkPreview | "loading" | "none" {
  // The answer is kept with the link it is for, so a new link reads "loading" without a reset in the effect.
  const [state, setState] = useState<{ url: string; preview: LinkPreview | "none" } | null>(null);
  useEffect(() => {
    let live = true;
    void loadPreview(url).then((preview) => live && setState({ url, preview: preview ?? "none" }));
    return () => {
      live = false;
    };
  }, [url]);
  return state?.url === url ? state.preview : "loading";
}
