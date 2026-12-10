// The "What's new" file of a version (issue #200, boards "25 · What's new"): `shared/whats-new/<version>.json`, one per
// release. The gateway serves them (server/whats-new.mts) so they stay out of the web bundle, the dialog draws them
// (web/src/components/kinbot/WhatsNew.tsx) and `scripts/release-notes.mts` writes the GitHub release body from the same
// file, so the two never say different things. This file is the format and the one place that reads it: the gateway, the
// page and the release script all go through `parseWhatsNewFile`.
//
// A file is untrusted text the way a release body is (it can come from a mirror or an older install), so reading it
// keeps only what the dialog may show: plain strings with markup, control characters and direction overrides stripped,
// icons from a closed list, deep links from a closed set of places in the app, and images only over https from GitHub.
//
//   {
//     "important": true,                      // opens the dialog by itself, once; false lights only the badge's dot
//     "date": "2026-12-09",                   // optional; the release's date is used without it
//     "items": [                              // up to 7 highlights, newest-first as written
//       {
//         "icon": "languages",                // one of WHATS_NEW_ICONS
//         "title": { "en": "…", "pt-BR": "…" },   // pt-BR is optional: the dialog shows English with a note
//         "text":  { "en": "…", "pt-BR": "…" },
//         "try":   { "go": "settings/general", "label": { "en": "Try it" } },   // optional: a place in the app
//         "image": { "url": "https://github.com/…/releases/download/…/shot.png", "alt": { "en": "…" } }   // optional
//       }
//     ],
//     "fixes": [{ "en": "…" }],               // optional short list, shown for a version that is only fixes
//     "moreFixes": 12                         // optional: "And 12 more fixes and improvements"
//   }
import type { Locale } from "./i18n/index.mts";

/** A string in the languages the app speaks. English is the source; Portuguese may be missing. */
export type Localized = { en: string; "pt-BR"?: string };

export const WHATS_NEW_ICONS = [
  "sparkles",
  "languages",
  "folder-lock",
  "key-round",
  "audio-lines",
  "bot",
  "shield-check",
  "zap",
  "bell",
  "wand-sparkles",
  "gift",
  "mic",
  "palette",
  "smartphone",
  "wrench",
  "heart-pulse",
  "globe",
  "book-open",
  "lightbulb",
  "image",
] as const;
export type WhatsNewIconName = (typeof WHATS_NEW_ICONS)[number];

export interface WhatsNewItem {
  icon: WhatsNewIconName;
  title: Localized;
  text: Localized;
  /** "Try it": a place in the app (see `parseGo`); the dialog closes and goes there. */
  try?: { go: string; label?: Localized };
  image?: { url: string; alt?: Localized };
}

export interface WhatsNewFile {
  important: boolean;
  /** YYYY-MM-DD, or null: the release's own date is used. */
  date: string | null;
  items: WhatsNewItem[];
  fixes: Localized[];
  /** "And N more fixes and improvements" (0 for none). */
  moreFixes: number;
}

export const MAX_ITEMS = 7;
export const MAX_FIXES = 6;
const MAX_TITLE = 80;
const MAX_TEXT = 280;
const MAX_URL = 600;
const MAX_FILE_BYTES = 64 * 1024;

/** The places a "Try it" may go. Anything else in a file is dropped with the link. */
const GO_PAGES = new Set(["home", "work", "needs", "chats", "map", "routines"]);
const GO_SECTION = /^settings\/([a-z][a-z0-9.-]{0,39})$/;
export type Go = { kind: "page"; page: string } | { kind: "settings"; section: string };
export function parseGo(value: unknown): Go | null {
  if (typeof value !== "string") return null;
  if (GO_PAGES.has(value)) return { kind: "page", page: value };
  const section = GO_SECTION.exec(value);
  return section ? { kind: "settings", section: section[1] } : null;
}

/** Hosts a release's image may come from: GitHub's own, over https. */
const IMAGE_HOSTS = [/^github\.com$/, /(^|\.)githubusercontent\.com$/];
export function safeImageUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_URL) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return IMAGE_HOSTS.some((host) => host.test(url.hostname)) ? url.href : null;
  } catch {
    return null;
  }
}

/** Plain text: no tags, no control characters, no direction overrides, one line of words. */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const flat = value
    .replace(/<(script|style|template|iframe|object|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<[^>]*>?/g, "")
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩​-‏]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function localized(value: unknown, max: number): Localized | null {
  if (typeof value === "string") {
    const en = plainText(value, max);
    return en ? { en } : null;
  }
  if (!value || typeof value !== "object") return null;
  const en = plainText((value as Record<string, unknown>).en, max);
  if (!en) return null;
  const pt = plainText((value as Record<string, unknown>)["pt-BR"], max);
  return pt ? { en, "pt-BR": pt } : { en };
}

function readItem(raw: unknown): WhatsNewItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const title = localized(item.title, MAX_TITLE);
  const text = localized(item.text, MAX_TEXT);
  if (!title || !text) return null;
  const icon = WHATS_NEW_ICONS.find((name) => name === item.icon) ?? "sparkles";
  const out: WhatsNewItem = { icon, title, text };
  const tryIt = item.try as Record<string, unknown> | undefined;
  if (tryIt && typeof tryIt === "object" && parseGo(tryIt.go)) {
    const label = localized(tryIt.label, 40);
    out.try = { go: tryIt.go as string, ...(label ? { label } : null) };
  }
  const image = item.image as Record<string, unknown> | undefined;
  const url = image && typeof image === "object" ? safeImageUrl(image.url) : null;
  if (url) {
    const alt = localized(image!.alt, MAX_TEXT);
    out.image = { url, ...(alt ? { alt } : null) };
  }
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A file's content as the dialog may show it, or null when it holds nothing to show (or isn't a file at all). */
export function parseWhatsNewFile(raw: unknown): WhatsNewFile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const file = raw as Record<string, unknown>;
  const items = (Array.isArray(file.items) ? file.items : [])
    .slice(0, MAX_ITEMS)
    .map(readItem)
    .filter((item): item is WhatsNewItem => item !== null);
  const fixes = (Array.isArray(file.fixes) ? file.fixes : [])
    .slice(0, MAX_FIXES)
    .map((fix) => localized(fix, MAX_TEXT))
    .filter((fix): fix is Localized => fix !== null);
  if (!items.length && !fixes.length) return null;
  const more = Number(file.moreFixes);
  const date = typeof file.date === "string" && DATE.test(file.date) && !Number.isNaN(Date.parse(file.date));
  return {
    // A version that is only fixes is never important, whatever the file says.
    important: file.important === true && items.length > 0,
    date: date ? (file.date as string) : null,
    items,
    fixes,
    moreFixes: Number.isInteger(more) && more > 0 ? Math.min(more, 9999) : 0,
  };
}

/** Parse a file's text; null for anything too big, not JSON, or holding nothing. */
export function readWhatsNewText(text: string): WhatsNewFile | null {
  if (text.length > MAX_FILE_BYTES) return null;
  try {
    return parseWhatsNewFile(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The string in the person's language; English when there is no translation (`fallback` says so). */
export function pickText(value: Localized, locale: Locale): { text: string; fallback: boolean } {
  const own = locale === "en" ? undefined : value[locale];
  return own ? { text: own, fallback: false } : { text: value.en, fallback: locale !== "en" };
}

/** True when a file has English text that the person's language doesn't (so the dialog says "Only in English"). */
export function englishOnly(file: WhatsNewFile, locale: Locale): boolean {
  if (locale === "en") return false;
  const strings = [...file.items.flatMap((item) => [item.title, item.text]), ...file.fixes];
  return strings.length > 0 && strings.every((value) => !value[locale]);
}

// ---------- versions ----------

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
export const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);
/** Negative when a comes before b. Versions only (an invalid one sorts first). A preview comes before its release. */
export function compareVersions(a: string, b: string): number {
  const x = VERSION.exec(a),
    y = VERSION.exec(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  return x[4].localeCompare(y[4], "en", { numeric: true });
}

/** What the gateway answers for one version of `GET /api/whats-new`. */
export interface WhatsNewEntry {
  version: string;
  /** YYYY-MM-DD or an ISO time, else null. */
  date: string | null;
  important: boolean;
  /** The release's page on GitHub. */
  url: string | null;
  /** The file for this version, or null when there is none. */
  file: WhatsNewFile | null;
  /** The GitHub release's body when there is no file: the app parses it as it always has. Null when there is none either. */
  notes: string | null;
}
export interface WhatsNewAnswer {
  /** The version the gateway runs. */
  current: string;
  /** Newest first, at most WHATS_NEW_KEEP. */
  versions: WhatsNewEntry[];
  /** True when older versions than these exist (the dialog ends with "Earlier versions on GitHub"). */
  more: boolean;
}
/** The app keeps the last 10 versions; older ones point to GitHub. */
export const WHATS_NEW_KEEP = 10;
