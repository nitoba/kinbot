// (#125) The room router as the page knows it: the gateway's calls, the form's state and what it sends, and every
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
} from "../../../../shared/router.mts";
import { t, fmt, getLocale } from "../i18n.ts";

export { BUILT_IN, PROTOCOL_LABELS, VENDORS, placementText, requestPreview } from "../../../../shared/router.mts";
export type {
  KeyPlacement,
  Protocol,
  ProviderDraft,
  ProviderView,
  RouterView,
  TestResult,
  Vendor,
} from "../../../../shared/router.mts";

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
    throw new RouterFailure(t("router.notAnswering"));
  }
  const parsed: unknown = await response.json().catch(() => null);
  if (!response.ok || !record(parsed))
    throw new RouterFailure(
      record(parsed) && typeof parsed.error === "string" ? parsed.error : t("words.somethingRetry"),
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
  {
    id: "builtin",
    get label() {
      return t("router.builtIn");
    },
    get hint() {
      return t("router.justKey");
    },
  },
  {
    id: "custom",
    get label() {
      return t("words.custom");
    },
    get hint() {
      return t("router.yourUrl");
    },
  },
  {
    id: "local",
    get label() {
      return t("router.onComputer");
    },
    get hint() {
      return t("router.noKey");
    },
  },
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
  return requestPreview(draftOf(form), form.tab === "local" ? null : (hint ?? t("router.keyHere")));
}

/** Where a person makes a key, for the wrong-key result's "Open OpenRouter keys". */
export const keysLink = (form: FormState): { label: string; url: string } | null =>
  form.tab === "builtin"
    ? { label: t("router.openKeys", { label: BUILT_IN[form.vendor].label }), url: BUILT_IN[form.vendor].keysUrl }
    : null;

export const VENDOR_LIST = VENDORS.map((id) => ({ id, ...BUILT_IN[id] }));

// ── words ─────────────────────────────────────────────────────────────────────────────────────────────────────

export const PAUSE_WORDS: Record<string, string> = {
  timeout: "timeout",
  get auth() {
    return t("router.keyRefused");
  },
  get credits() {
    return t("router.noCredits");
  },
  get "not-found"() {
    return t("router.notFound");
  },
  get "rate-limit"() {
    return t("router.tooMany");
  },
  get server() {
    return t("router.providerError");
  },
  unreachable: "unreachable",
  redirect: "redirected",
  get "bad-reply"() {
    return t("router.badReply");
  },
  refusal: "declined",
};

/** The card's title: "OpenRouter · jev-1.14", the model's version tail only. */
export const cardTitle = (provider: ProviderView) => `${provider.label} · ${provider.model.replace(/^.*\//, "")}`;

/** The card's second line: the key's hint and where it goes, or "no key". */
export const cardLine = (provider: ProviderView) =>
  provider.hasKey
    ? t("router.keyLine", { hint: provider.keyHint ?? "…", placement: placementText(provider.placement) })
    : t("router.noKeyLine");

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit", hour12: false });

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
  const count =
    view.used > 0 || view.status === "limit" ? t("router.today", { used: view.used, limit: view.limit }) : null;
  if (view.status === "paused") {
    const why = view.pauseReason ? (PAUSE_WORDS[view.pauseReason] ?? view.pauseReason) : t("router.noAnswer");
    return {
      tone: "warn",
      pill: view.pausedUntil ? t("router.pausedBack", { time: clock(view.pausedUntil) }) : t("router.paused"),
      note: t("router.notAnswered", { why }),
      fix: { id: "try-now", label: t("router.tryNow") },
      count,
    };
  }
  if (view.status === "limit")
    return {
      tone: "quiet",
      pill: t("router.limitReached"),
      note: t("router.limitNote", { limit: view.limit }),
      fix: { id: "raise-limit", label: t("router.raise") },
      count,
    };
  if (view.status === "key-unreadable")
    return {
      tone: "bad",
      pill: t("router.needsKey"),
      note: t("router.keyUnreadable"),
      fix: { id: "paste-key", label: t("router.pasteKey") },
      count,
    };
  return {
    tone: "good",
    pill: view.lastTest ? t("router.works", { ms: view.lastTest.ms }) : t("router.ready"),
    note: null,
    fix: null,
    count,
  };
}

/** What Remove says before it does anything: how many rooms use the router, and what happens to them. */
export function removeText(label: string, rooms: readonly { name: string }[]): { title: string; body: string } {
  const names = rooms.map((room) => `#${room.name}`);
  const list =
    names.length <= 1
      ? names.join("")
      : getLocale() === "en"
        ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
        : fmt.list(names);
  const uses = rooms.length === 0 ? t("router.noRooms") : t("router.usedBy", { count: rooms.length, list });
  return { title: t("router.removeAsk", { label }), body: t("router.keyDeleted", { uses }) };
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
  const options: ResponderOption[] = [
    { id: "lead", title: t("router.leadAnswers"), sub: t("router.asToday", { name: input.leadName }) },
  ];
  const view = input.router;
  if (view?.provider || input.current === "router") {
    const stopped = view && view.status !== "ready" && view.status !== "none";
    options.push({
      id: "router",
      title: t("router.picks"),
      sub: stopped
        ? t("router.leadForNow", {
            state: t(
              view.status === "paused"
                ? "router.paused"
                : view.status === "limit"
                  ? "router.limitReached"
                  : "router.needsKey",
            ),
            name: input.leadName,
          })
        : t("router.fits"),
      warn: !!stopped,
    });
  }
  options.push(
    { id: "everyone", title: t("router.everyone"), sub: "" },
    { id: "mentions", title: t("router.nobody"), sub: "" },
  );
  return options;
}

/** The header pill's words for the room's current answer. */
export const PILL_WORDS: Record<Responder, string> = {
  get lead() {
    return t("router.pillLead");
  },
  get router() {
    return t("router.pillRouter");
  },
  get everyone() {
    return t("router.everyone");
  },
  get mentions() {
    return t("router.pillNobody");
  },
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
