// fork (#125): the room router's saved setup. One file, `router.json`, in the keys' folder (the isolation wrapper hides
// the folder whole, and `beforeWrite` checks it before every write, like the password hash and the Executor token).
// What is secret is sealed with the Vault's key, the way `transcription.json` seals its keys: the provider, where its key
// goes and the key. Beside the seal sit only the words the card shows ("OpenRouter · jev-1.14", the address, the
// key's last four), the daily limit and count, and the last passing test, so a seal that can't be opened (Kinbot moved to
// another computer) still gives the page a card that says "Paste the key again".
// The Vault itself (`vault_*`) is never used: a bot can read its `botCanRead` items.
import { promises as fs } from "node:fs";
import { decrypt, encrypt, loadOrCreateKey, type VaultEnvelope } from "./vault.mts";
import {
  BUILT_IN,
  DEFAULT_LIMIT,
  DEFAULT_MODEL,
  MAX_LIMIT,
  MIN_LIMIT,
  PROTOCOLS,
  VENDORS,
  keyHint,
  type KeyPlacement,
  type ProviderDraft,
  type ProviderView,
  type Vendor,
} from "../shared/fork-router.mts";
import { readPrivate } from "./fork-executor-saved.mts";
import { isPrivateAddress } from "../shared/fork-private-host.mts";
import { replaceFile } from "./fork-safe-write.mts";
import type { Endpoint } from "./fork-router-protocols.mts";

const refuse = (message: string) => Object.assign(new Error(message), { status: 400 });

export const MAX_KEY = 512;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
const QUERY_NAME = /^[A-Za-z0-9_.~-]{1,64}$/;
/** Headers a key never goes in: the request would break, or the key would be sent as something else. */
const FORBIDDEN_HEADERS = new Set([
  "host",
  "content-length",
  "content-type",
  "cookie",
  "transfer-encoding",
  "connection",
  "accept",
  "upgrade",
]);

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const hasControl = (value: string) => [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);

/** A key the way `cloud-transcription` takes one: no space or control character, not long. Null when blank. */
export function parseKey(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw refuse("That API key doesn't look right.");
  const key = value.trim();
  if (key === "") return null;
  if (key.length > MAX_KEY || /\s/.test(key) || hasControl(key)) throw refuse("That API key doesn't look right.");
  return key;
}

/**
 * The address a person typed: https, or http only to this computer or the home network, no credentials in it and no
 * fragment. A key sent over plain http to a public address would travel in the clear.
 */
export function parseAddress(value: unknown, { local }: { local: boolean }): string {
  const raw = text(value);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw refuse("Type the whole address, starting with https://.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw refuse("The address must start with https:// (or http:// for this computer).");
  if (url.username || url.password)
    throw refuse("Don't put a user or password in the address: the key has its own field.");
  const privateHost = isPrivateAddress(url.hostname);
  if (url.protocol === "http:" && !privateHost)
    throw refuse("Only addresses on this computer or your network may use http://. Use https://.");
  if (local && !privateHost)
    throw refuse("“On this computer” takes an address on this computer or your network. Use Custom for an online one.");
  url.hash = "";
  return url.toString();
}

export function parsePlacement(value: unknown): KeyPlacement {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const where = input.in === "query" ? "query" : input.in === "header" ? "header" : null;
  if (!where) throw refuse("Choose where the key goes: a header or the address.");
  const name = text(input.name);
  if (where === "header" ? !HEADER_NAME.test(name) : !QUERY_NAME.test(name))
    throw refuse("That name can't be used for the key.");
  if (where === "header" && FORBIDDEN_HEADERS.has(name.toLowerCase())) throw refuse(`The key can't go in “${name}”.`);
  if (where === "query") return { in: "query", name, scheme: "raw" };
  const scheme = input.scheme === "Bearer" ? "Bearer" : input.scheme === "prefix" ? "prefix" : "raw";
  if (scheme !== "prefix") return { in: "header", name, scheme };
  const prefix = text(input.prefix);
  if (!prefix || prefix.length > 32 || hasControl(prefix)) throw refuse("Type the word that comes before the key.");
  return { in: "header", name, scheme, prefix };
}

function parseModel(value: unknown, fallback: string): string {
  const model = text(value) || fallback;
  if (model.length > 128 || hasControl(model)) throw refuse("That model name can't be used.");
  return model;
}

const parseProtocol = (value: unknown) => {
  if (!PROTOCOLS.includes(value as (typeof PROTOCOLS)[number])) throw refuse("Pick what this address speaks.");
  return value as (typeof PROTOCOLS)[number];
};

/** The provider a person described, checked; anything the page could not have made is refused. */
export function parseProvider(value: unknown): ProviderDraft {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (input.kind === "builtin") {
    if (!VENDORS.includes(input.vendor as Vendor)) throw refuse("Pick one of the listed providers.");
    const vendor = input.vendor as Vendor;
    return { kind: "builtin", vendor, model: parseModel(input.model, BUILT_IN[vendor].models[0]!) };
  }
  if (input.kind === "custom") {
    const protocol = parseProtocol(input.protocol);
    return {
      kind: "custom",
      url: parseAddress(input.url, { local: false }),
      protocol,
      model: parseModel(input.model, DEFAULT_MODEL[protocol]),
      placement: parsePlacement(input.placement),
    };
  }
  if (input.kind === "local") {
    const protocol = parseProtocol(input.protocol);
    return {
      kind: "local",
      url: parseAddress(input.url, { local: true }),
      protocol,
      model: parseModel(input.model, DEFAULT_MODEL[protocol]),
    };
  }
  throw refuse("Pick built in, custom or on this computer.");
}

/** Whether a model name is needed and missing: a chat model has no default. */
export const needsModel = (provider: ProviderDraft) =>
  provider.kind !== "builtin" && provider.protocol === "chat-json" && provider.model === "";

export const needsKey = (provider: ProviderDraft) => provider.kind !== "local";

/**
 * A saved key is reused only where it was meant to go: the same vendor, or the same host over the same scheme and with the
 * key in the same place. Another host, a move from a header to the address (where logs keep it) or another header name is
 * a new place for it, and the person pastes it again.
 */
export function sameService(a: ProviderDraft, b: ProviderDraft): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "builtin" && b.kind === "builtin") return a.vendor === b.vendor;
  if (a.kind === "custom" && b.kind === "custom") {
    const [from, to] = [new URL(a.url), new URL(b.url)];
    const [x, y] = [a.placement, b.placement];
    return (
      from.host === to.host &&
      from.protocol === to.protocol &&
      x.in === y.in &&
      x.name.toLowerCase() === y.name.toLowerCase() &&
      x.scheme === y.scheme &&
      (x.prefix ?? "") === (y.prefix ?? "")
    );
  }
  return false;
}

export function endpointFor(provider: ProviderDraft, key: string | null): Endpoint {
  if (provider.kind === "builtin") {
    const built = BUILT_IN[provider.vendor];
    return { url: built.url, protocol: built.protocol, model: provider.model, key, placement: built.placement };
  }
  return {
    url: provider.url,
    protocol: provider.protocol,
    model: provider.model,
    key: provider.kind === "custom" ? key : null,
    placement: provider.kind === "custom" ? provider.placement : null,
  };
}

const labelOf = (provider: ProviderDraft) =>
  provider.kind === "builtin" ? BUILT_IN[provider.vendor].label : new URL(provider.url).host;

export function viewOf(provider: ProviderDraft, key: string | null): ProviderView {
  const endpoint = endpointFor(provider, key);
  return {
    kind: provider.kind,
    label: labelOf(provider),
    model: provider.model,
    protocol: endpoint.protocol,
    vendor: provider.kind === "builtin" ? provider.vendor : null,
    url: endpoint.url,
    placement: endpoint.placement,
    keyHint: key ? keyHint(key) : null,
    hasKey: !!key,
  };
}

// ── the file ─────────────────────────────────────────────────────────────────────────────────────────────────

type Sealed = { provider: ProviderDraft; key: string | null; threshold: number };
type Shown = { view: ProviderView };
export type LastTest = { ms: number; at: string };
export type Usage = { day: string; count: number };
type Stored = {
  version: 1;
  limit: number;
  usage: Usage;
  lastTest: LastTest | null;
  shown: Shown | null;
  sealed: VaultEnvelope | null;
};

export const DEFAULT_THRESHOLD = 0.6;
const EMPTY: Stored = {
  version: 1,
  limit: DEFAULT_LIMIT,
  usage: { day: "", count: 0 },
  lastTest: null,
  shown: null,
  sealed: null,
};

/** The local calendar day: "daily" means until the person's midnight. */
export const dayOf = (at: Date) =>
  `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

export type RouterSetup = { provider: ProviderDraft; key: string | null; threshold: number };
export type Opened = { state: "none" } | { state: "unreadable" } | { state: "ready"; setup: RouterSetup };

export function createRouterStore({
  file,
  keyFile,
  beforeWrite,
  now = () => new Date(),
  warn = console.warn,
}: {
  file: string;
  keyFile: string;
  beforeWrite?: () => void;
  now?: () => Date;
  warn?: (message: string) => void;
}) {
  let cache: Stored | undefined;
  let opened: Opened | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let generation = 0;
  const serial = <T,>(task: () => Promise<T>) => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  function read(): Stored {
    if (cache) return cache;
    try {
      const body = readPrivate(file);
      if (body === null) {
        cache = structuredClone(EMPTY);
        return cache;
      }
      const raw = JSON.parse(body) as Partial<Stored>;
      const limit =
        Number.isInteger(raw.limit) && raw.limit! >= MIN_LIMIT && raw.limit! <= MAX_LIMIT ? raw.limit! : DEFAULT_LIMIT;
      const usage =
        raw.usage && typeof raw.usage.day === "string" && Number.isInteger(raw.usage.count) ? raw.usage : EMPTY.usage;
      const lastTest =
        raw.lastTest && Number.isFinite(raw.lastTest.ms) && typeof raw.lastTest.at === "string" ? raw.lastTest : null;
      cache = {
        version: 1,
        limit,
        usage,
        lastTest,
        shown: raw.shown?.view ? raw.shown : null,
        sealed: raw.sealed ?? null,
      };
    } catch {
      warn("Room router: the saved setup couldn't be read, so it is ignored.");
      cache = structuredClone(EMPTY);
    }
    return cache;
  }

  /**
   * Opens the seal; a file that is there but won't open is "unreadable", never half used. A result is cached only when no key
   * replacement (`exclusive`) finished while it was being worked out: one that read the file and the key on either side of the swap
   * would otherwise cache "unreadable" for a setup that opens fine.
   */
  async function openNow(): Promise<Opened> {
    for (;;) {
      if (opened) return opened;
      const started = generation;
      const stored = read();
      let result: Opened;
      if (!stored.sealed) result = { state: "none" };
      else {
        try {
          const sealed = decrypt(
            await loadOrCreateKey(keyFile, { create: false }),
            stored.sealed,
          ) as unknown as Partial<Sealed>;
          const provider = parseProvider(sealed.provider);
          const key = parseKey(sealed.key);
          if (needsKey(provider) && !key) throw new Error("no key");
          result = {
            state: "ready",
            setup: { provider, key, threshold: Number(sealed.threshold) || DEFAULT_THRESHOLD },
          };
        } catch {
          result = { state: "unreadable" };
        }
      }
      if (started === generation) return (opened = result);
    }
  }
  /** What readers outside the queue use: after every write queued before them (and a key replacement in progress). */
  const settled = () =>
    queue.then(
      () => {},
      () => {},
    );
  async function open(): Promise<Opened> {
    await settled();
    return openNow();
  }

  async function write(next: Stored, nextOpened: Opened) {
    beforeWrite?.();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    cache = next;
    opened = nextOpened;
  }

  return {
    open,
    /**
     * runs `work` after every write queued before it and before any queued after (a decision counted, a setup
     * saved), then forgets what was cached, so the next call reads the file `work` left. The key replacement swaps the file and
     * the key under it: a cached copy written back afterwards would put an envelope of the old key on disk.
     */
    exclusive<T>(work: () => Promise<T>): Promise<T> {
      return serial(async () => {
        try {
          return await work();
        } finally {
          cache = undefined;
          opened = undefined;
          generation += 1;
        }
      });
    },
    /** What the page may read of the setup: never the key. */
    shown() {
      const stored = read();
      return {
        provider: stored.shown?.view ?? null,
        limit: stored.limit,
        usage: stored.usage,
        lastTest: stored.lastTest,
      };
    },
    /** Saves a tested setup. A blank key keeps the saved one when the same provider is edited. */
    save(provider: ProviderDraft, key: string | null, passed: LastTest) {
      return serial(async () => {
        const stored = read();
        const previous = await openNow();
        const kept =
          key ??
          (previous.state === "ready" && sameService(previous.setup.provider, provider) ? previous.setup.key : null);
        const effective = needsKey(provider) ? kept : null;
        if (needsKey(provider) && !effective) throw refuse("Paste the API key first.");
        const setup: RouterSetup = {
          provider,
          key: effective,
          threshold: previous.state === "ready" ? previous.setup.threshold : DEFAULT_THRESHOLD,
        };
        const sealed = encrypt(await loadOrCreateKey(keyFile), setup);
        await write(
          { ...stored, shown: { view: viewOf(provider, effective) }, sealed, lastTest: passed },
          { state: "ready", setup },
        );
      });
    },
    /** The key a test may reuse: the saved one, when the edit stays on the same kind of provider. */
    async savedKeyFor(provider: ProviderDraft) {
      const current = await open();
      return current.state === "ready" && sameService(current.setup.provider, provider) ? current.setup.key : null;
    },
    remove() {
      return serial(async () => {
        const stored = read();
        await write({ ...EMPTY, limit: stored.limit, usage: stored.usage }, { state: "none" });
      });
    },
    setLimit(limit: unknown) {
      return serial(async () => {
        if (!Number.isInteger(limit) || (limit as number) < MIN_LIMIT || (limit as number) > MAX_LIMIT)
          throw refuse(`The daily limit is between ${MIN_LIMIT} and ${MAX_LIMIT} decisions.`);
        await write({ ...read(), limit: limit as number }, await openNow());
      });
    },
    recordTest(passed: LastTest) {
      return serial(async () => write({ ...read(), lastTest: passed }, await openNow()));
    },
    /** Counts one decision toward today's limit; false (counting nothing) once the limit is reached. */
    count() {
      return serial(async () => {
        const stored = read();
        const day = dayOf(now());
        const used = stored.usage.day === day ? stored.usage.count : 0;
        if (used >= stored.limit) return false;
        await write({ ...stored, usage: { day, count: used + 1 } }, await openNow());
        return true;
      });
    },
    used() {
      const stored = read();
      return stored.usage.day === dayOf(now()) ? stored.usage.count : 0;
    },
    /** Takes the file away entirely (tests and "start over"). */
    async wipe() {
      beforeWrite?.();
      await fs.rm(file, { force: true });
      cache = undefined;
      opened = undefined;
    },
  };
}
export type RouterStore = ReturnType<typeof createRouterStore>;
