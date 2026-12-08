// fork (#125): the room router as the page knows it: the gateway's calls, the form's state and what it sends, and every
// sentence the page and the room menu say about the router's state. Pure and without React, so the tests read the words.
import {
  BUILT_IN,
  DEFAULT_MODEL,
  VENDORS,
  keyHint,
  placementText,
  requestPreview,
  type KeyPlacement,
  type Protocol,
  type ProviderDraft,
  type ProviderView,
  type RouterView,
  type TestResult,
  type Vendor,
} from "../../../../shared/fork-router.mts";

export { BUILT_IN, PROTOCOL_LABELS, VENDORS, placementText, requestPreview } from "../../../../shared/fork-router.mts";
export type {
  KeyPlacement,
  Protocol,
  ProviderDraft,
  ProviderView,
  RouterView,
  TestResult,
  Vendor,
} from "../../../../shared/fork-router.mts";

// ── the gateway ───────────────────────────────────────────────────────────────────────────────────────────────

export class RouterFailure extends Error {}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function call<T>(method: string, body?: unknown, path = "/api/router", signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      signal,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new RouterFailure("Kinbot isn't answering. Check this device's connection and try again.");
  }
  const parsed: unknown = await response.json().catch(() => null);
  if (!response.ok || !record(parsed))
    throw new RouterFailure(
      record(parsed) && typeof parsed.error === "string" ? parsed.error : "Something went wrong. Try again.",
    );
  return parsed as T;
}

/** What the form sends: the provider, and the key only when one was typed (blank keeps the saved one). */
export type RouterInput = { provider: ProviderDraft; apiKey?: string };

export type SaveAnswer = { result: TestResult; saved: boolean; router: RouterView };

export const routerApi = {
  get: (signal?: AbortSignal) => call<RouterView>("GET", undefined, "/api/router", signal),
  test: (input: RouterInput) => call<{ result: TestResult }>("POST", input, "/api/router/test").then((a) => a.result),
  save: (input: RouterInput) => call<SaveAnswer>("PUT", input),
  setLimit: (limit: number) => call<RouterView>("PATCH", { limit }),
  resume: () => call<RouterView>("POST", {}, "/api/router/resume"),
  remove: () => call<RouterView & { removedFrom: { id: string; name: string }[] }>("DELETE"),
};

// ── one place that tells the page the router changed ─────────────────────────────────────────────────────────

const listeners = new Set<() => void>();
/** Settings changed the router: the room menu (and any other reader) asks the gateway again. */
export const routerChanged = () => listeners.forEach((listener) => listener());
export const onRouterChanged = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

// ── the add / edit form ───────────────────────────────────────────────────────────────────────────────────────

export type Tab = ProviderDraft["kind"];
export const TABS: readonly { id: Tab; label: string; hint: string }[] = [
  { id: "builtin", label: "Built in", hint: "Just the key" },
  { id: "custom", label: "Custom", hint: "Your URL" },
  { id: "local", label: "On this computer", hint: "No key" },
];

export type Scheme = KeyPlacement["scheme"];

export type FormState = {
  tab: Tab;
  vendor: Vendor;
  model: string;
  key: string;
  url: string;
  protocol: Protocol;
  where: KeyPlacement["in"];
  name: string;
  scheme: Scheme;
  prefix: string;
};

export const LOCAL_URL = "http://localhost:1234/v1/systemone";

export const blankForm = (tab: Tab = "builtin"): FormState => ({
  tab,
  vendor: "typesafe",
  model: BUILT_IN.typesafe.models[0]!,
  key: "",
  url: tab === "local" ? LOCAL_URL : "",
  protocol: "systemone",
  where: "header",
  name: "authorization",
  scheme: "Bearer",
  prefix: "",
});

/** The form a saved provider opens as, key blank: leaving it blank keeps the saved key. */
export function formOf(provider: ProviderView): FormState {
  const base = blankForm(provider.kind);
  if (provider.kind === "builtin" && provider.vendor)
    return { ...base, vendor: provider.vendor, model: provider.model };
  const placement = provider.placement;
  return {
    ...base,
    model: provider.model,
    url: provider.url,
    protocol: provider.protocol,
    ...(provider.kind === "custom" && placement
      ? { where: placement.in, name: placement.name, scheme: placement.scheme, prefix: placement.prefix ?? "" }
      : {}),
  };
}

/** Another card picked: its model and nothing else carries over. */
export const pickVendor = (form: FormState, vendor: Vendor): FormState => ({
  ...form,
  vendor,
  model: BUILT_IN[vendor].models[0]!,
});

/** What "Speaks" picked: a model that belongs to the old protocol is replaced by the new one's default. */
export function pickProtocol(form: FormState, protocol: Protocol): FormState {
  const own = Object.values(DEFAULT_MODEL);
  return {
    ...form,
    protocol,
    model: own.includes(form.model) || form.model === "" ? DEFAULT_MODEL[protocol] : form.model,
  };
}

export function draftOf(form: FormState): ProviderDraft {
  if (form.tab === "builtin") return { kind: "builtin", vendor: form.vendor, model: form.model.trim() };
  if (form.tab === "local")
    return { kind: "local", url: form.url.trim(), protocol: form.protocol, model: form.model.trim() };
  const placement: KeyPlacement =
    form.where === "query"
      ? { in: "query", name: form.name.trim(), scheme: "raw" }
      : {
          in: "header",
          name: form.name.trim(),
          scheme: form.scheme,
          ...(form.scheme === "prefix" ? { prefix: form.prefix.trim() } : {}),
        };
  return { kind: "custom", url: form.url.trim(), protocol: form.protocol, model: form.model.trim(), placement };
}

export const inputOf = (form: FormState): RouterInput => ({
  provider: draftOf(form),
  ...(form.tab !== "local" && form.key.trim() ? { apiKey: form.key.trim() } : {}),
});

/** Whether Test and Save have what they need. A saved key stands in for a blank field when editing. */
export function formReady(form: FormState, hasSavedKey: boolean): boolean {
  if (form.tab !== "local" && !form.key.trim() && !hasSavedKey) return false;
  if (form.tab === "builtin") return form.model.trim() !== "";
  if (form.url.trim() === "" || (form.protocol === "chat-json" && form.model.trim() === "")) return false;
  return (
    form.tab === "local" ||
    (form.name.trim() !== "" && (form.scheme !== "prefix" || form.where === "query" || form.prefix.trim() !== ""))
  );
}

/**
 * Whether the saved key still goes where it was meant to: the same vendor, or the same host over the same scheme with the key
 * in the same place (the gateway's `sameService`). Anything else needs the key pasted again.
 */
export function keyStillApplies(saved: ProviderView | null, form: FormState): boolean {
  if (!saved?.hasKey || saved.kind !== form.tab) return false;
  if (form.tab === "builtin") return saved.vendor === form.vendor;
  if (form.tab !== "custom") return false;
  try {
    const [from, to] = [new URL(saved.url), new URL(form.url.trim())];
    const place = saved.placement;
    if (!place || from.host !== to.host || from.protocol !== to.protocol) return false;
    const now = draftOf(form);
    const next = now.kind === "custom" ? now.placement : null;
    return (
      !!next &&
      place.in === next.in &&
      place.name.toLowerCase() === next.name.toLowerCase() &&
      place.scheme === next.scheme &&
      (place.prefix ?? "") === (next.prefix ?? "")
    );
  } catch {
    return false;
  }
}

/** "What Kinbot will send": the lines of the request, the key shown by its hint. */
export function previewOf(form: FormState, saved: ProviderView | null): string[] {
  const hint = form.key.trim() ? keyHint(form.key.trim()) : keyStillApplies(saved, form) ? saved!.keyHint : null;
  return requestPreview(draftOf(form), form.tab === "local" ? null : (hint ?? "(the key goes here)"));
}

/** Where a person makes a key, for the wrong-key result's "Open OpenRouter keys". */
export const keysLink = (form: FormState): { label: string; url: string } | null =>
  form.tab === "builtin"
    ? { label: `Open ${BUILT_IN[form.vendor].label} keys`, url: BUILT_IN[form.vendor].keysUrl }
    : null;

export const VENDOR_LIST = VENDORS.map((id) => ({ id, ...BUILT_IN[id] }));

// ── words ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAUSE_WORDS: Record<string, string> = {
  timeout: "timeout",
  auth: "key refused",
  credits: "no credits",
  "not-found": "address not found",
  "rate-limit": "too many requests",
  server: "provider error",
  unreachable: "unreachable",
  redirect: "redirected",
  "bad-reply": "unexpected reply",
  refusal: "declined",
};

/** The card's title: "OpenRouter · jev-1.14", the model's version tail only. */
export const cardTitle = (provider: ProviderView) => `${provider.label} · ${provider.model.replace(/^.*\//, "")}`;

/** The card's second line: the key's hint and where it goes, or "no key". */
export const cardLine = (provider: ProviderView) =>
  provider.hasKey ? `key ${provider.keyHint ?? "…"} · ${placementText(provider.placement)}` : "no key · this computer";

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

export type CardState = {
  tone: "good" | "warn" | "bad" | "quiet";
  /** The pill on the card. */
  pill: string;
  /** The sentence under the title in a state that stops the router, or null. */
  note: string | null;
  /** The one action that fixes it: the card's primary button. */
  fix: { id: "try-now" | "raise-limit" | "paste-key"; label: string } | null;
  /** "412 of 500 today", shown when the router has been used. */
  count: string | null;
};

export function cardState(view: RouterView): CardState {
  const count = view.used > 0 || view.status === "limit" ? `${view.used} of ${view.limit} today` : null;
  if (view.status === "paused") {
    const why = view.pauseReason ? (PAUSE_WORDS[view.pauseReason] ?? view.pauseReason) : "no answer";
    return {
      tone: "warn",
      pill: view.pausedUntil ? `Paused · back ${clock(view.pausedUntil)}` : "Paused",
      note: `It didn't answer 3 times in a row (${why}). Rooms use their lead until then.`,
      fix: { id: "try-now", label: "Try now" },
      count,
    };
  }
  if (view.status === "limit")
    return {
      tone: "quiet",
      pill: "Limit reached",
      note: `${view.limit} decisions today. Rooms use their lead until midnight.`,
      fix: { id: "raise-limit", label: "Raise the limit" },
      count,
    };
  if (view.status === "key-unreadable")
    return {
      tone: "bad",
      pill: "Needs the key again",
      note: "The saved key couldn't be opened on this computer. Paste it again.",
      fix: { id: "paste-key", label: "Paste key" },
      count,
    };
  return {
    tone: "good",
    pill: view.lastTest ? `Works · ${view.lastTest.ms} ms` : "Ready",
    note: null,
    fix: null,
    count,
  };
}

/** What Remove says before it does anything: how many rooms use the router, and what happens to them. */
export function removeText(label: string, rooms: readonly { name: string }[]): { title: string; body: string } {
  const names = rooms.map((room) => `#${room.name}`);
  const list = names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const uses =
    rooms.length === 0
      ? "No room uses the router."
      : `${rooms.length} ${rooms.length === 1 ? "room uses" : "rooms use"} the router: ${list}. ${rooms.length === 1 ? "Its" : "Their"} lead will answer again.`;
  return { title: `Remove ${label}?`, body: `${uses} The key is deleted.` };
}

// ── the room's menu ───────────────────────────────────────────────────────────────────────────────────────────

export type Responder = "lead" | "router" | "everyone" | "mentions";

export type ResponderOption = { id: Responder; title: string; sub: string; warn?: boolean };

/**
 * "When nobody is @mentioned": the four answers, in the board's order. "The router picks" is there only once a provider is
 * set up, and while it is paused (or over its limit) it says the lead answers for now.
 */
export function responderOptions(input: {
  leadName: string;
  router: RouterView | null;
  current: Responder;
}): ResponderOption[] {
  const options: ResponderOption[] = [{ id: "lead", title: "The lead answers", sub: `${input.leadName}, as today` }];
  const view = input.router;
  if (view?.provider || input.current === "router") {
    const stopped = view && view.status !== "ready" && view.status !== "none";
    options.push({
      id: "router",
      title: "The router picks",
      sub: stopped
        ? `${view.status === "paused" ? "Paused" : view.status === "limit" ? "Limit reached" : "Needs the key again"} · ${input.leadName} (lead) answers for now`
        : "The bot that fits the message",
      warn: !!stopped,
    });
  }
  options.push(
    { id: "everyone", title: "Everyone answers", sub: "" },
    { id: "mentions", title: "Nobody, until called", sub: "" },
  );
  return options;
}

/** The header pill's words for the room's current answer. */
export const PILL_WORDS: Record<Responder, string> = {
  lead: "Lead answers",
  router: "Router picks",
  everyone: "Everyone answers",
  mentions: "Nobody until called",
};

// ── what each bot is good at ──────────────────────────────────────────────────────────────────────────────────

export const MAX_LINE = 160;

/** The lines the editor starts from: the room's own, then the bot's role the first time. */
export function startLines(
  members: readonly { slug: string }[],
  routing: Record<string, string> | undefined,
  roles: Record<string, string | undefined>,
): Record<string, string> {
  return Object.fromEntries(
    members.map((m) => [m.slug, (routing?.[m.slug] ?? roles[m.slug] ?? "").slice(0, MAX_LINE)]),
  );
}

/** Only the lines the person changed go to the gateway. */
export function changedLines(
  start: Record<string, string>,
  now: Record<string, string>,
): Record<string, string> | null {
  const changed = Object.fromEntries(
    Object.entries(now).filter(([slug, line]) => line.trim() !== (start[slug] ?? "").trim()),
  );
  return Object.keys(changed).length > 0 ? changed : null;
}

/** The glance: whether a turn is waiting for the router, so the faces look at the message. */
export function isPicking(input: {
  responder: Responder;
  turn: { status: string; text: string; mentions: string[]; runs: readonly unknown[] } | null | undefined;
  names: readonly string[];
}): boolean {
  const turn = input.turn;
  if (input.responder !== "router" || !turn || turn.status !== "running" || turn.runs.length > 0) return false;
  if (turn.mentions.length > 0) return false;
  const text = turn.text.toLowerCase();
  return !input.names.some((name) => text.includes(`@${name.toLowerCase()}`)) && !/@(all|everyone)\b/.test(text);
}
