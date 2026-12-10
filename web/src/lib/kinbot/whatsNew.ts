// What's new after an update (issue #200), the parts that decide and shape, with no React: which versions are unseen, what a
// version's rows are in the person's language, the date's words, and when the dialog may open by itself. The dialog is
// components/kinbot/WhatsNew.tsx; the file format is shared/whats-new.mts.
import { formatDate, translate, type Locale } from "../../../../shared/i18n/index.mts";
import {
  compareVersions,
  hasFallback,
  isVersion,
  pickText,
  type WhatsNewAnswer,
  type WhatsNewEntry,
  type WhatsNewIconName,
} from "../../../../shared/whats-new.mts";
import { parseReleaseNotes } from "../releaseNotes";

/** Where GitHub keeps every release: the way out of "no notes", "couldn't load" and "earlier versions". */
export const RELEASES_URL = "https://github.com/nitoba/kinbot/releases";

// ---------- what is unseen ----------

/** True when the running version is newer than the one the owner has read. No version seen yet (an older gateway) is "nothing new". */
export function isUnseen(seen: string | null | undefined, current: string | null | undefined): boolean {
  return isVersion(seen) && isVersion(current) && compareVersions(current, seen) > 0;
}

/** The answer's versions newer than `seen`, newest first. */
export function unseenEntries(answer: WhatsNewAnswer | null, seen: string | null | undefined): WhatsNewEntry[] {
  if (!answer || !isVersion(seen)) return [];
  return answer.versions.filter((entry) => compareVersions(entry.version, seen) > 0);
}

/** Opens by itself only for a version marked important, and not again for a version that already did (even if it was closed with Esc). */
export function wantsToOpen(unseen: readonly WhatsNewEntry[], openedFor: string | null): boolean {
  const newest = unseen[0];
  return Boolean(newest) && unseen.some((entry) => entry.important) && newest.version !== openedFor;
}

// ---------- one version, as the dialog draws it ----------

export interface NoteRow {
  icon: WhatsNewIconName;
  title: string;
  text: string;
  /** "Try it": where it goes (shared/whats-new.mts parseGo) and its words. */
  go: { target: string; label: string } | null;
  image: { url: string; alt: string } | null;
}
export interface EntryView {
  version: string;
  /** "today", "9 de dezembro": what the version's heading says, or null when no date is known. */
  when: string | null;
  important: boolean;
  rows: NoteRow[];
  /** The short list of a version that is only fixes. */
  fixes: string[];
  /** "And 12 more fixes and improvements." (the file's count, or the release body's own footer), or null. */
  more: string | null;
  /** Something shown is English though the app isn't ("Only available in English"). */
  english: boolean;
  /** Nothing to show: the dialog says "This version has no notes". */
  empty: boolean;
  url: string | null;
}

const asDate = (value: string): Date | null => {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** "today", else "9 de dezembro" (with the year when it isn't this one). Null for a date that isn't one. */
export function dateWords(value: string | null, now: Date, locale: Locale): string | null {
  const date = value ? asDate(value) : null;
  if (!date) return null;
  if (date.toDateString() === now.toDateString()) return translate(locale, "whatsNew.today");
  return formatDate(locale, date, date.getFullYear() === now.getFullYear() ? "dayMonthLong" : "dateLong");
}

/** A version's rows in the person's language: its file's, else the highlights of its GitHub release body (English). */
export function viewEntry(entry: WhatsNewEntry, locale: Locale, now: Date = new Date()): EntryView {
  const base = { version: entry.version, when: dateWords(entry.date, now, locale), url: entry.url };
  const file = entry.file;
  if (file) {
    const rows: NoteRow[] = file.items.map((item) => ({
      icon: item.icon,
      title: pickText(item.title, locale).text,
      text: pickText(item.text, locale).text,
      go: item.try
        ? {
            target: item.try.go,
            label: item.try.label ? pickText(item.try.label, locale).text : translate(locale, "whatsNew.try"),
          }
        : null,
      image: item.image
        ? { url: item.image.url, alt: item.image.alt ? pickText(item.image.alt, locale).text : "" }
        : null,
    }));
    return {
      ...base,
      important: file.important,
      rows,
      fixes: file.fixes.map((fix) => pickText(fix, locale).text),
      more: file.moreFixes ? translate(locale, "whatsNew.moreFixes", { count: file.moreFixes }) : null,
      english: hasFallback(file, locale),
      empty: false,
    };
  }
  // No file: GitHub's body, as the app has always read it. It is English, so a Portuguese app says so.
  const notes = parseReleaseNotes(entry.notes);
  const rows: NoteRow[] = notes.highlights.map((item) => ({
    icon: "sparkles",
    title: item.label ?? item.text,
    text: item.label ? item.text : "",
    go: null,
    image: null,
  }));
  const fixes = rows.length ? [] : notes.changes.slice(0, 6).map((change) => change.title);
  const empty = !rows.length && !fixes.length && !notes.footer;
  return {
    ...base,
    important: false,
    rows,
    fixes,
    more: notes.footer,
    english: !empty && locale !== "en",
    empty,
  };
}

/** A collapsed version's one line: "4 new things · A, B…" or, with only fixes, "Fixes and improvements". */
export function summaryLine(view: EntryView, locale: Locale): string {
  if (!view.rows.length) return translate(locale, "whatsNew.fixesTitle");
  const titles = view.rows
    .slice(0, 2)
    .map((row) => row.title)
    .join(", ");
  return translate(locale, "whatsNew.summary", {
    count: view.rows.length,
    titles: view.rows.length > 2 ? `${titles}…` : titles,
  });
}

// ---------- when it may open by itself ----------

/** How long the person must have left the keyboard and pointer alone: a dialog that arrives mid-click or mid-Enter takes it. */
export const IDLE_MS = 2500;

export interface Calm {
  /** The answer is in, there is something unseen, it is important and it hasn't opened for this version yet. */
  wants: boolean;
  /** Another dialog (or the settings page's own) is open. */
  dialogOpen: boolean;
  /** The first-run guide is active or paused, or not yet known. */
  guideBusy: boolean;
  /** "Share anonymous usage stats?" is waiting to be asked. */
  statsPending: boolean;
  /** An approval or a question waits on screen. */
  requestOnScreen: boolean;
  /** A field with text in it has the focus, or a draft is saved unsent. */
  draftInProgress: boolean;
  /** The tab is in the background. */
  hidden: boolean;
  /** Milliseconds since the last key, click or touch. */
  idleFor: number;
}

export const whatsNewMayOpen = (c: Calm): boolean =>
  c.wants &&
  !c.dialogOpen &&
  !c.guideBusy &&
  !c.statsPending &&
  !c.requestOnScreen &&
  !c.draftInProgress &&
  !c.hidden &&
  c.idleFor >= IDLE_MS;

/** The chat drafts the page keeps in localStorage (lib/chatDrafts.ts): text, or an attachment or failed message waiting. */
export function hasUnsentDraft(storage: Pick<Storage, "length" | "key" | "getItem">): boolean {
  try {
    for (let at = 0; at < storage.length; at++) {
      const key = storage.key(at);
      if (!key?.startsWith("bot.draft.")) continue;
      const value = storage.getItem(key) ?? "";
      if (!key.startsWith("bot.draft.state.")) {
        if (value.trim()) return true;
        continue;
      }
      const state: unknown = JSON.parse(value || "null");
      if (state && typeof state === "object") {
        const { attachments, failed } = state as { attachments?: unknown; failed?: unknown };
        if ((Array.isArray(attachments) && attachments.length) || (Array.isArray(failed) && failed.length)) return true;
      }
    }
  } catch {
    // Storage blocked or unreadable: no draft to protect that we can see.
  }
  return false;
}

/** A card that waits on the person (an approval, a question) is on screen: a key or click now may be meant for it. */
export const requestOnScreen = (doc: Pick<Document, "querySelector">): boolean =>
  doc.querySelector('.rich-card[data-waiting], .rich-tokens[data-tone="warn"]') !== null;

/** A text field with something in it has the focus. */
export function typingNow(doc: Pick<Document, "activeElement">): boolean {
  const el = doc.activeElement as (HTMLElement & { value?: string }) | null;
  if (!el) return false;
  if (el.isContentEditable) return (el.textContent ?? "").trim().length > 0;
  return /^(INPUT|TEXTAREA)$/.test(el.tagName) && typeof el.value === "string" && el.value.trim().length > 0;
}
