// fork (#125): what the room router's gateway code and its Settings page both know: the protocols, the built-in
// providers, where a key goes in a request, the text of "What Kinbot will send", the two sample messages a test uses and
// the shape of what the page may read (never the key). Pure, so the page and the gateway can't drift on what is sent.
export const PROTOCOLS = ["systemone", "gemini-decisions", "openai-decisions", "chat-json"] as const;
export type Protocol = (typeof PROTOCOLS)[number];

/** The words under "Speaks". */
export const PROTOCOL_LABELS: Record<Protocol, string> = {
  systemone: "Jev (systemone)",
  "gemini-decisions": "Gemini decisions",
  "openai-decisions": "OpenAI decisions",
  "chat-json": "Any chat model (JSON)",
};

/** A model a protocol's own service answers to, offered when the form has none yet. */
export const DEFAULT_MODEL: Record<Protocol, string> = {
  systemone: "jev-latest",
  "gemini-decisions": "gemini-decision-1",
  "openai-decisions": "gpt-6-luna",
  "chat-json": "",
};

export type KeyPlacement = {
  in: "header" | "query";
  name: string;
  scheme: "Bearer" | "raw" | "prefix";
  /** For `scheme: "prefix"`: the word before the key (`Api-Key` gives `Api-Key <key>`). */
  prefix?: string;
};

export const VENDORS = ["typesafe", "openrouter", "gemini", "openai"] as const;
export type Vendor = (typeof VENDORS)[number];

const BEARER: KeyPlacement = { in: "header", name: "authorization", scheme: "Bearer" };

export const BUILT_IN: Record<
  Vendor,
  {
    label: string;
    tagline: string;
    url: string;
    protocol: Protocol;
    placement: KeyPlacement;
    models: string[];
    keysUrl: string;
  }
> = {
  typesafe: {
    label: "TypeSafe",
    tagline: "Jev · the fastest",
    url: "https://api.typesafe.ai/v1/systemone",
    protocol: "systemone",
    placement: BEARER,
    models: ["jev-latest", "jev-1.14.0"],
    keysUrl: "https://typesafe.ai",
  },
  openrouter: {
    label: "OpenRouter",
    tagline: "Jev and Gemini, one key",
    url: "https://openrouter.ai/api/alpha/decisions",
    protocol: "systemone",
    placement: BEARER,
    models: ["typesafe/jev-1.14", "google/gemini-decision-1"],
    keysUrl: "https://openrouter.ai/settings/keys",
  },
  gemini: {
    label: "Google",
    tagline: "gemini-decision-1",
    url: "https://generativelanguage.googleapis.com/v1beta/decisions",
    protocol: "gemini-decisions",
    placement: { in: "header", name: "x-goog-api-key", scheme: "raw" },
    models: ["gemini-decision-1"],
    keysUrl: "https://aistudio.google.com/apikey",
  },
  openai: {
    label: "OpenAI",
    tagline: "Decisions API",
    url: "https://api.openai.com/v1/decisions",
    protocol: "openai-decisions",
    placement: BEARER,
    models: ["gpt-6-luna"],
    keysUrl: "https://platform.openai.com/api-keys",
  },
};

/** What the person typed (or what is saved), before the gateway checks it. */
export type ProviderDraft =
  | { kind: "builtin"; vendor: Vendor; model: string }
  | { kind: "custom"; url: string; protocol: Protocol; model: string; placement: KeyPlacement }
  | { kind: "local"; url: string; protocol: Protocol; model: string };

/** A header's lower-case name, `Authorization: Bearer` style, for the card's second line. */
export function placementText(placement: KeyPlacement | null): string {
  if (!placement) return "no key";
  if (placement.in === "query") return `?${placement.name}=`;
  const name = placement.name.replace(
    /(^|-)([a-z])/g,
    (_, dash: string, letter: string) => dash + letter.toUpperCase(),
  );
  return placement.scheme === "Bearer"
    ? `${name}: Bearer`
    : placement.scheme === "prefix"
      ? `${name}: ${placement.prefix ?? ""}…`
      : name;
}

/** The address, the headers and the key placed where the person said; the one place that rule lives. */
export function withKey(
  address: string,
  key: string | null,
  placement: KeyPlacement | null,
): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {};
  const url = new URL(address);
  if (key && placement) {
    if (placement.in === "query") url.searchParams.set(placement.name, key);
    else
      headers[placement.name.toLowerCase()] =
        placement.scheme === "Bearer"
          ? `Bearer ${key}`
          : placement.scheme === "prefix"
            ? `${(placement.prefix ?? "").trimEnd()} ${key}`.trimStart()
            : key;
  }
  headers["content-type"] = "application/json";
  headers.accept = "application/json";
  return { url: url.toString(), headers };
}

/** `sk-or-…7f2a`: the vendor's own prefix, when it has one, and the last four. Too short a key shows only the end. */
export function keyHint(key: string): string {
  if (key.length < 12) return "…";
  const prefix = /^[a-z]+(?:-[a-z]+)*-/i.exec(key)?.[0].slice(0, 8) ?? "";
  return `${prefix}…${key.slice(-4)}`;
}

/** The provider's address and where its key goes: built-ins have both fixed. */
export function endpointOf(provider: ProviderDraft): {
  url: string;
  protocol: Protocol;
  placement: KeyPlacement | null;
} {
  if (provider.kind === "builtin") {
    const built = BUILT_IN[provider.vendor];
    return { url: built.url, protocol: built.protocol, placement: built.placement };
  }
  return {
    url: provider.url,
    protocol: provider.protocol,
    placement: provider.kind === "custom" ? provider.placement : null,
  };
}

/** "What Kinbot will send": the request line and headers, the key shown only by its hint. */
export function requestPreview(provider: ProviderDraft, key: string | null): string[] {
  const { url, placement } = endpointOf(provider);
  let sent: { url: string; headers: Record<string, string> };
  try {
    sent = withKey(url, key, placement);
  } catch {
    return ["POST (type the address first)"];
  }
  const lines = [`POST ${sent.url.replaceAll("%E2%80%A6", "…")}`]; // the hint's ellipsis, as typed
  if (!placement) lines.push("(no key)");
  else if (!key)
    lines.push(
      placement.in === "header"
        ? `${placement.name.toLowerCase()}: (the key goes here)`
        : "(the key goes in the address)",
    );
  for (const [name, value] of Object.entries(sent.headers)) if (name !== "accept") lines.push(`${name}: ${value}`);
  return lines;
}

/** The two messages a test sends, with two made-up bots: one must be chosen, the other must answer nobody. */
export const TEST_BOTS = [
  { id: "b0", name: "Atlas", description: "Money, invoices and spreadsheets" },
  { id: "b1", name: "Dev", description: "Code, CI and deploys" },
] as const;
export const TEST_CASES = [
  { message: "Did the staging deploy finish?", expect: "b1" },
  { message: "thanks!", expect: null },
] as const;

export const DEFAULT_LIMIT = 500;
export const MIN_LIMIT = 10;
export const MAX_LIMIT = 100_000;
/** The failures in a row that pause the router, and for how long. */
export const FAILURES_TO_PAUSE = 3;
export const PAUSE_MS = 5 * 60_000;

export type TestFailure =
  | "auth"
  | "credits"
  | "not-found"
  | "rate-limit"
  | "rejected"
  | "server"
  | "timeout"
  | "unreachable"
  | "redirect"
  | "bad-reply"
  | "refusal"
  | "unsure";

/** One test's outcome, in words a person can act on. `detail` is the second line. */
export type TestResult =
  | { ok: true; ms: number; summary: string }
  | { ok: false; kind: TestFailure; title: string; detail: string; redirect?: { from: string; to: string } };

export type RouterStatus = "none" | "ready" | "paused" | "limit" | "key-unreadable";

/** The saved provider as the page reads it: addresses and a key's hint, never the key. */
export type ProviderView = {
  kind: ProviderDraft["kind"];
  /** The name on the card: the vendor, or the address's host. */
  label: string;
  model: string;
  protocol: Protocol;
  vendor: Vendor | null;
  url: string;
  placement: KeyPlacement | null;
  keyHint: string | null;
  hasKey: boolean;
};

export type RouterView = {
  status: RouterStatus;
  provider: ProviderView | null;
  /** Decisions allowed a day, and how many today's count has used. */
  limit: number;
  used: number;
  /** ISO time the pause ends; set only while `status` is "paused". */
  pausedUntil: string | null;
  pauseReason: string | null;
  /** The last test that passed: the card's "Works · 180 ms". */
  lastTest: { ms: number; at: string } | null;
  /** The rooms set to "The router picks": who goes back to their lead when it is removed. */
  rooms: { id: string; name: string }[];
};
