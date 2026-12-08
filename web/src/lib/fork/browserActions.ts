// fork: what a Bot did in T3's browser, for the Browser view's action line and its timeline (#119). T3 keeps an
// `actionTimeline` per tab, but it only ever goes to the agent (inside `preview_snapshot`); no stream message carries
// it. Kinbot builds the same thing from what it does receive: the run's `preview_*` tool items, which come with the
// input, the status and the times. Nothing is invented: an item the data cannot describe is a line with its verb only.
//
// Two privacy rules live here. Text the Bot typed is shown as a count, never the characters (the item's input holds
// them; nothing below reads `text`, `values` or `paths` as content). And a snapshot's page text is read only for the
// names of elements (`button "Emitir nota" [ref=e12]`), never shown as it is.
import { shortToolName } from "../botMessages.ts";
import type { TurnItem } from "../types.ts";

export type BrowserActionKind =
  | "open"
  | "close"
  | "go"
  | "click"
  | "type"
  | "press"
  | "select"
  | "upload"
  | "drag"
  | "hover"
  | "scroll"
  | "look"
  | "script"
  | "wait"
  | "dialog"
  | "resize"
  | "appearance"
  | "record";
export type BrowserActionState = "running" | "done" | "failed";

export type BrowserAction = {
  /** The id of the first item of the group. */
  id: string;
  kind: BrowserActionKind;
  runId: string | null;
  ordinal: number;
  state: BrowserActionState;
  /** "Clicking “Emitir nota”" while it runs, "Clicked “Emitir nota”" after, "Couldn't click “Emitir nota”" when it failed. */
  text: string;
  /** When it started (ISO), for the timeline's clock. */
  at: string | null;
  /** How many calls the line stands for ("Scrolled down ×4"). */
  count: number;
  /** The domain the page was on, when the call says. */
  domain: string | null;
  /** The snapshot item that holds a picture, when the call produced one. */
  picture: TurnItem | null;
  /** A recording call: which one. */
  recording: "start" | "stop" | null;
};

/** The keys whose names are shown; any other key is "a key". */
const NAMED_KEYS: Record<string, string> = {
  Enter: "Enter",
  Tab: "Tab",
  Escape: "Esc",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "Page Up",
  PageDown: "Page Down",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, `F${index + 1}`])),
};
const SKIPPED = new Set(["status", "list", "recording_status"]);
const KINDS: Record<string, BrowserActionKind> = {
  open: "open",
  close: "close",
  navigate: "go",
  snapshot: "look",
  screenshot: "look",
  evaluate: "script",
  wait_for: "wait",
  dialog: "dialog",
  resize: "resize",
  set_appearance: "appearance",
  recording_start: "record",
  recording_stop: "record",
};

export const toolOf = (item: TurnItem) => shortToolName(String(item.toolName ?? item.tool ?? item.name ?? ""));
export const isBrowserItem = (item: TurnItem) =>
  (item.type === "dynamic_tool" || item.type === "mcp_tool_call") &&
  toolOf(item).startsWith("preview_") &&
  !SKIPPED.has(toolOf(item).slice("preview_".length));

function record(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return record(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** "https://www.nfse.gov.br/EmissorNacional/Notas/Emitir" → "nfse.gov.br". */
export function domainOf(url: string): string | null {
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "");
    return host || null;
  } catch {
    return null;
  }
}
/** What comes before a path segment that is a secret: `/reset/<token>`, `/invite/<code>`, `/auth/<ticket>`. */
const SECRET_AFTER =
  /^(reset|token|tokens|auth|oauth|invite|verify|confirm|password|magic|session|activate|unsubscribe|share|key|secret|code|redeem|recover|callback)$/i;
/** Bits per character of a string's own letters: random tokens are high, words are low. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / text.length) * Math.log2(count / text.length);
  return bits;
}
/** A path segment that looks like a token, an id or a one-time link, not like a place: it is never shown. */
export function looksSecret(segment: string, previous?: string): boolean {
  if (previous && SECRET_AFTER.test(previous)) return !/^[a-z]{1,12}$/.test(segment);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  if (segment.length >= 24 && /^[A-Za-z0-9_\-+=.~%]+$/.test(segment)) return true;
  if (segment.length >= 12 && /\d/.test(segment) && /[A-Za-z]/.test(segment) && entropy(segment) >= 3.2) return true;
  return segment.length >= 8 && /^[0-9a-f]+$/i.test(segment) && /\d/.test(segment);
}
/** The path of a page with every secret-looking segment as `…`, and never the query or the fragment. */
export function safePath(url: string): string | null {
  try {
    const path = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).pathname;
    const parts = path.split("/").filter(Boolean);
    const shown = parts.map((part, index) => {
      let decoded = part;
      try {
        decoded = decodeURIComponent(part);
      } catch {
        /* shown as it is, if it is not a secret */
      }
      let before: string | undefined;
      try {
        before = index > 0 ? decodeURIComponent(parts[index - 1]!) : undefined;
      } catch {
        before = parts[index - 1];
      }
      return looksSecret(decoded, before) ? "…" : decoded;
    });
    return shown.length ? `/${shown.join("/")}` : "";
  } catch {
    return null;
  }
}
/** "/EmissorNacional/Notas/Emitir" → "Notas › Emitir": the last two segments, as words. */
function pathWords(url: string): string | null {
  const path = safePath(url);
  if (path === null) return null;
  const parts = path
    .split("/")
    .filter(Boolean)
    .slice(-2)
    .map((part) => (part === "…" ? part : part.replace(/[-_]+/g, " ").replace(/\.[a-z0-9]{2,5}$/i, "")));
  return parts.length ? parts.join(" › ") : null;
}

/** The page's url as a call reports it: the input of navigate, or `toolIcon.pageUrl` of any result. */
function pageUrl(item: TurnItem): string {
  const input = record(item.input);
  const target = record(input.target);
  const fromOutput = record(record(item.output).toolIcon).pageUrl;
  return str(input.url) || str(target.url) || str(fromOutput);
}

/** `button "Emitir nota" [ref=e12]` → { e12: "Emitir nota" }: the names of the elements a snapshot listed. */
export function refNames(output: unknown): Map<string, string> {
  const text = (typeof output === "string" ? output : JSON.stringify(output ?? ""))
    .replace(/\\"/g, '"')
    .replace(/\\n/g, "\n");
  const names = new Map<string, string>();
  for (const match of text.matchAll(/\[ref=(e?\d+)\]/g)) {
    const at = match.index ?? 0;
    const before = /"([^"\n]{1,80})"\s*(?:\[[^\]\n]*\]\s*)*$/.exec(text.slice(Math.max(0, at - 120), at));
    const after = /^\s*(?:\[[^\]\n]*\]\s*)*"([^"\n]{1,80})"/.exec(
      text.slice(at + match[0].length, at + match[0].length + 120),
    );
    const name = (before ?? after)?.[1]?.trim();
    if (name && !names.has(match[1]!)) names.set(match[1]!, name);
  }
  return names;
}

const quote = (name: string | null) =>
  name ? `“${name.length > 40 ? `${name.slice(0, 39).trimEnd()}…` : name}”` : null;
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

type Words = { ing: string; ed: string; can: string };
function words(
  item: TurnItem,
  kind: BrowserActionKind,
  label: string | null,
  previousDomain: string | null,
): { w: Words; target: string } {
  const input = record(item.input);
  const named = quote(label);
  switch (kind) {
    case "click": {
      const doubled = (num(input.clickCount) ?? 1) > 1;
      const right = input.button === "right";
      const verb = doubled ? "double-click" : right ? "right-click" : "click";
      const ing = doubled ? "Double-clicking" : right ? "Right-clicking" : "Clicking";
      const ed = doubled ? "Double-clicked" : right ? "Right-clicked" : "Clicked";
      return { w: { ing, ed, can: verb }, target: named ?? "on the page" };
    }
    case "type": {
      // Only the length: the characters never leave the item.
      const count = str(input.text).length;
      const where = named ? ` in ${named}` : "";
      return { w: { ing: "Typing", ed: "Typed", can: "type" }, target: `${plural(count, "character")}${where}` };
    }
    case "press": {
      const mods = Array.isArray(input.modifiers)
        ? input.modifiers.filter((m): m is string => typeof m === "string").map((m) => (m === "Control" ? "Ctrl" : m))
        : [];
      // Only a named key is shown: a letter or a digit could be part of a password, so it is "a key".
      const keyName = NAMED_KEYS[str(input.key)];
      return {
        w: { ing: "Pressing", ed: "Pressed", can: "press" },
        target: keyName ? [...mods, keyName].join("+") : "a key",
      };
    }
    case "select":
      return {
        w: { ing: "Choosing", ed: "Chose", can: "choose" },
        target: named ? `an option in ${named}` : "an option",
      };
    case "upload": {
      const count = Array.isArray(input.paths) ? input.paths.length : 0;
      return {
        w: { ing: "Sending", ed: "Sent", can: "send" },
        target: count === 0 && Array.isArray(input.paths) ? "no file" : count > 1 ? `${count} files` : "a file",
      };
    }
    case "drag":
      return { w: { ing: "Dragging", ed: "Dragged", can: "drag" }, target: named ? `to ${named}` : "an item" };
    case "hover":
      return { w: { ing: "Hovering over", ed: "Hovered over", can: "hover over" }, target: named ?? "the page" };
    case "scroll": {
      const dx = num(input.deltaX) ?? 0,
        dy = num(input.deltaY) ?? 0;
      const way = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "up" : "down";
      return { w: { ing: "Scrolling", ed: "Scrolled", can: "scroll" }, target: way };
    }
    case "go": {
      const url = pageUrl(item);
      const domain = domainOf(url);
      if (domain && previousDomain === domain) {
        const place = pathWords(url);
        if (place) return { w: { ing: "Going to", ed: "Went to", can: "go to" }, target: place };
      }
      return { w: { ing: "Opening", ed: "Opened", can: "open" }, target: domain ?? "a page" };
    }
    case "look":
      return { w: { ing: "Looking at", ed: "Looked at", can: "look at" }, target: "the page" };
    case "script":
      return { w: { ing: "Running", ed: "Ran", can: "run" }, target: "a script on the page" };
    case "wait":
      return { w: { ing: "Waiting for", ed: "Waited for", can: "wait for" }, target: "the page" };
    case "dialog":
      return { w: { ing: "Answering", ed: "Answered", can: "answer" }, target: "a page dialog" };
    case "resize":
      return { w: { ing: "Resizing", ed: "Resized", can: "resize" }, target: "the window" };
    case "appearance":
      return { w: { ing: "Changing", ed: "Changed", can: "change" }, target: "how the page looks" };
    case "record":
      return toolOf(item).endsWith("stop")
        ? { w: { ing: "Stopping", ed: "Stopped", can: "stop" }, target: "the recording" }
        : { w: { ing: "Starting", ed: "Started", can: "start" }, target: "a recording" };
    case "open":
      return { w: { ing: "Opening", ed: "Opened", can: "open" }, target: "a browser tab" };
    case "close":
      return { w: { ing: "Closing", ed: "Closed", can: "close" }, target: "the browser tab" };
  }
}

function kindOf(item: TurnItem): BrowserActionKind {
  const name = toolOf(item).slice("preview_".length);
  if (name === "act") {
    const action = str(record(item.input).action);
    return (
      (["click", "type", "hover", "select", "drag", "upload", "press", "scroll"] as const).find(
        (kind) => kind === action,
      ) ?? "click"
    );
  }
  return KINDS[name] ?? "script";
}

const stateOf = (item: TurnItem): BrowserActionState =>
  item.status === "failed" ? "failed" : item.status === "completed" ? "done" : "running";
const hasPicture = (item: TurnItem) =>
  Boolean(item.viewedImagePath) ||
  (Array.isArray(item.outputImages) && item.outputImages.length > 0) ||
  /"image"/.test(JSON.stringify(item.output ?? "").slice(0, 2000));
const GROUPED = new Set<BrowserActionKind>(["scroll", "look", "wait"]);

/** The text of one call, in the tense of its state. */
export function actionText(item: TurnItem, label: string | null, previousDomain: string | null): string {
  const kind = kindOf(item);
  const { w, target } = words(item, kind, label, previousDomain);
  const state = stateOf(item);
  return state === "running"
    ? `${w.ing} ${target}`
    : state === "failed"
      ? `Couldn't ${w.can} ${target}`
      : `${w.ed} ${target}`;
}

/**
 * The calls of the browser, in the order T3 recorded them, one line each, except a run of scrolls, looks or waits, which
 * is one line with a count. Element names come from the snapshot before the call (`aria-ref=e12` carries no name).
 */
export function browserActions(items: readonly TurnItem[], only?: { runId: string | null }): BrowserAction[] {
  const calls = items
    .filter((item) => isBrowserItem(item) && (only === undefined || (item.runId ?? null) === only.runId))
    .toSorted((a, b) => a.ordinal - b.ordinal);
  const all = items.toSorted((a, b) => a.ordinal - b.ordinal);
  const out: BrowserAction[] = [];
  let names = new Map<string, string>();
  let domain: string | null = null;
  let scanned = 0;
  for (const item of calls) {
    // The latest snapshot recorded before this call names the elements it points at.
    for (; scanned < all.length && all[scanned]!.ordinal < item.ordinal; scanned++) {
      const before = all[scanned]!;
      if (isBrowserItem(before) && toolOf(before) === "preview_snapshot" && before.output != null)
        names = refNames(before.output);
    }
    const kind = kindOf(item);
    const input = record(item.input);
    const ref = /aria-ref=(e?\d+)/.exec(str(input.locator))?.[1] ?? /aria-ref=(e?\d+)/.exec(str(input.target))?.[1];
    const label = ref ? (names.get(ref) ?? null) : null;
    const state = stateOf(item);
    const url = pageUrl(item);
    const picture = toolOf(item) === "preview_snapshot" && hasPicture(item) ? item : null;
    const previous = out.at(-1);
    if (
      previous &&
      GROUPED.has(kind) &&
      previous.kind === kind &&
      previous.runId === (item.runId ?? null) &&
      previous.state !== "running" &&
      !picture &&
      !previous.picture
    ) {
      const count = previous.count + 1;
      const base = actionText(item, label, domain);
      out[out.length - 1] = { ...previous, count, state, text: `${base} ×${count}`, ordinal: item.ordinal };
    } else {
      out.push({
        id: item.id,
        kind,
        runId: item.runId ?? null,
        ordinal: item.ordinal,
        state,
        text: actionText(item, label, domain),
        at: item.startedAt ?? null,
        count: 1,
        domain: domainOf(url) ?? domain,
        picture,
        recording: kind === "record" ? (toolOf(item).endsWith("stop") ? "stop" : "start") : null,
      });
    }
    domain = domainOf(url) ?? domain;
  }
  return out;
}

/** What the card says about a run's browsing. */
export type BrowserRunSummary = {
  runId: string | null;
  /** The id of the first call: the card's place in the conversation. */
  firstId: string;
  firstOrdinal: number;
  count: number;
  /** The last line, in its tense. */
  line: string | null;
  lineState: BrowserActionState | null;
  domain: string | null;
  /** Now recording: the start time of a recording that has not stopped. */
  recordingSince: string | null;
};

/** One summary per run that used the browser, in the order of its first call. */
export function browserRuns(items: readonly TurnItem[]): BrowserRunSummary[] {
  const runs = new Map<string | null, TurnItem[]>();
  for (const item of items)
    if (isBrowserItem(item)) runs.set(item.runId ?? null, [...(runs.get(item.runId ?? null) ?? []), item]);
  const out: BrowserRunSummary[] = [];
  for (const [runId, calls] of runs) {
    const actions = browserActions(items, { runId });
    const last = actions.at(-1);
    const records = actions.filter((action) => action.recording);
    const recording = records.at(-1);
    out.push({
      runId,
      firstId: [...calls].toSorted((a, b) => a.ordinal - b.ordinal)[0]!.id,
      firstOrdinal: Math.min(...calls.map((call) => call.ordinal)),
      count: actions.reduce((total, action) => total + action.count, 0),
      line: last?.text ?? null,
      lineState: last?.state ?? null,
      domain: actions.toReversed().find((action) => action.domain)?.domain ?? null,
      recordingSince: recording?.recording === "start" ? recording.at : null,
    });
  }
  return out.toSorted((a, b) => a.firstOrdinal - b.firstOrdinal);
}

/** "10:44:51": the clock a timeline row wears. */
export function clock(at: string | null, locale?: string): string {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleTimeString(locale, { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "";
}

/** The line the bar shows: the call going on, else the last one. */
export function actionOf(actions: readonly BrowserAction[]): BrowserAction | null {
  return actions.findLast((action) => action.state === "running") ?? actions.at(-1) ?? null;
}
