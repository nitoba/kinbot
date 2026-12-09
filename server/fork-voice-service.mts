// fork (#75): an optional OpenAI-compatible transcription service for dictation (Settings › Voice › Transcription). One
// address, a model and a key. The setup is one file, `voice-service.json`, in the keys' folder (the isolation wrapper
// hides it whole, and `beforeWrite` checks it before every write, like `router.json`). The key is sealed with the
// Vault's key, together with the address and the model; beside the seal sit only the words the page shows (the address,
// the model, the key's last four characters), whether dictation uses it, and the last passing test. The page never
// receives the key.
// Test & save calls the service with a short silent recording and saves only when it answered like a transcription
// service; a failure says in plain words what the service answered, and nothing is saved.
// The audio goes to the address the person typed and nowhere else: a redirect is never followed (the key would travel
// to whatever answered), and http is for this computer or the home network only.
import { promises as fs } from "node:fs";
import type { ServiceFailure, ServiceTestResult, VoiceServiceView } from "../shared/fork-voice.mts";
import { SERVICE_DEFAULT_MODEL, dictationPrompt, serviceLanguage, type DictationMode } from "../shared/fork-voice.mts";
import { MAX_AUDIO_BYTES, MAX_LIVE_MS, wavSeconds } from "./cloud-transcription.mts";
import { readPrivate } from "./fork-executor-saved.mts";
import { isPrivateAddress } from "../shared/fork-private-host.mts";
import { parseAddress, parseKey } from "./fork-router-config.mts";
import { replaceFile } from "./fork-safe-write.mts";
import { decrypt, encrypt, loadOrCreateKey, type VaultEnvelope } from "./vault.mts";

const refuse = (message: string) => Object.assign(new Error(message), { status: 400 });
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

const TEST_TIMEOUT_MS = 20_000;
const TRANSCRIBE_TIMEOUT_MS = 90_000;
/** Where a cloud host keeps the credentials of the machine; never a transcription service. */
const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata", "instance-data"]);

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const hasControl = (value: string) => [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);

/** A model name: not empty (the default fills it), short, no control character. */
export function parseModel(value: unknown): string {
  const model = text(value) || SERVICE_DEFAULT_MODEL;
  if (model.length > 128 || hasControl(model)) throw refuse("That model name can't be used.");
  return model;
}

/**
 * The address a person typed, down to the folder the service's routes sit in: `https://api.groq.com/openai/v1`. The
 * full route, when pasted, is cut back. The cloud's metadata addresses are refused outright.
 */
export function parseServiceAddress(value: unknown): string {
  const raw = text(value);
  let address: string;
  try {
    address = parseAddress(raw, { local: false });
  } catch (error) {
    if (raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) throw refuse("Type the whole address, starting with https://.");
    throw error;
  }
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (METADATA_HOSTS.has(host) || host.startsWith("169.254.") || host === "fd00:ec2::254")
    throw refuse("That address isn't a transcription service.");
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/audio\/transcriptions$/, "");
  return url.toString().replace(/\/+$/, "");
}

const routeOf = (base: string) => `${base}/audio/transcriptions`;
const last4 = (key: string | null) => (key && key.length >= 8 ? key.slice(-4) : key ? "••••" : null);

/** A short silent recording (16 kHz, mono, 16-bit): enough for a service to answer, too little to cost anything. */
export function silentWav(seconds = 1, rate = 16_000): Buffer {
  const samples = Math.round(seconds * rate);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

// ── what a failure says ──────────────────────────────────────────────────────────────────────────────────────────

export class ServiceFailureError extends Error {
  kind: ServiceFailure;
  status?: number;
  constructor(kind: ServiceFailure, message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const reachFailure = (error: unknown, host: string): ServiceFailureError => {
  const name = (error as Error)?.name;
  const code = String(
    (error as { cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code ?? "",
  );
  if (name === "TimeoutError" || name === "AbortError" || code === "UND_ERR_HEADERS_TIMEOUT")
    return new ServiceFailureError("timeout", `${host} took too long to answer.`);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new ServiceFailureError("unreachable", `Couldn't find ${host}. Check the address for a typo.`);
  if (code === "ECONNREFUSED")
    return new ServiceFailureError("unreachable", `Nothing is listening at ${host}. Is the service running?`);
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code))
    return new ServiceFailureError(
      "unreachable",
      `${host}'s certificate isn't trusted, so Kinbot didn't send anything.`,
    );
  return new ServiceFailureError("unreachable", `Couldn't reach ${host}. Check the address and your connection.`);
};

/** The plain words for a service that answered with an error. Never the service's own text: it may quote the key. */
export function statusFailure(status: number, model: string, detail: string): ServiceFailureError {
  const said = `The service answered ${status}`;
  if (status === 401 || status === 403) return new ServiceFailureError("key", `${said}: the key was refused.`, status);
  if (status === 404 && /model/i.test(detail))
    return new ServiceFailureError("model", `${said}: it doesn't know the model “${model}”.`, status);
  if (status === 404)
    return new ServiceFailureError(
      "not-found",
      `${said}: nothing is at that address. The address usually ends in /v1.`,
      status,
    );
  if ((status === 400 || status === 422) && /model/i.test(detail))
    return new ServiceFailureError("model", `${said}: it doesn't accept the model “${model}”.`, status);
  if (status === 413) return new ServiceFailureError("too-large", `${said}: the recording was too big for it.`, status);
  if (status === 429)
    return new ServiceFailureError("limit", `${said}: it is limiting requests or your quota is used up.`, status);
  if (status >= 500)
    return new ServiceFailureError("server", `${said}: a problem on its side. Try again in a moment.`, status);
  return new ServiceFailureError("format", `${said}, which isn't what a transcription service says.`, status);
}

type Call = {
  url: string;
  model: string;
  key: string | null;
  wav: Buffer;
  language?: string;
  prompt?: string;
  timeoutMs: number;
};

/** A reply is a short JSON document: read at most this much of it, and keep at most this much of the transcript. */
const MAX_BODY = 1024 * 1024;
export const MAX_TEXT = 20_000;

/** The reply as JSON, or null when it isn't JSON or is larger than the cap (a service must not make the gateway hold it all). */
async function readJson(res: Response): Promise<unknown> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

/** The service's own words for what went wrong, read only to tell a wrong model from a wrong address. Never shown. */
function errorText(body: unknown): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string") return error;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "";
}

/** One call of POST {address}/audio/transcriptions: the transcript, or a ServiceFailureError. */
async function transcription(request: typeof globalThis.fetch, call: Call): Promise<string> {
  const host = new URL(call.url).host;
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(call.wav)], { type: "audio/wav" }), "speech.wav");
  form.set("model", call.model);
  form.set("response_format", "json");
  if (call.language) form.set("language", call.language);
  if (call.prompt) form.set("prompt", call.prompt);
  let res: Response;
  try {
    res = await request(routeOf(call.url), {
      method: "POST",
      headers: call.key ? { authorization: `Bearer ${call.key}` } : {},
      body: form,
      // The key goes to the address typed and to no other: a redirect would send it wherever the service points.
      redirect: "manual",
      signal: AbortSignal.timeout(call.timeoutMs),
    });
  } catch (error) {
    throw reachFailure(error, host);
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new ServiceFailureError(
      "redirect",
      `${host} redirected the request somewhere else, so Kinbot didn't follow it. Use the address it points to.`,
      res.status,
    );
  }
  const body = await readJson(res);
  if (!res.ok) {
    const detail = errorText(body);
    throw statusFailure(res.status, call.model, detail);
  }
  if (!/json/i.test(res.headers.get("content-type") ?? ""))
    throw new ServiceFailureError(
      "format",
      "It answered, but not like an OpenAI-compatible transcription service (the reply isn't JSON).",
      res.status,
    );
  const said = (body as { text?: unknown } | null)?.text;
  if (typeof said !== "string")
    throw new ServiceFailureError(
      "format",
      "It answered, but not like an OpenAI-compatible transcription service (no text in the reply).",
      res.status,
    );
  return said.trim().slice(0, MAX_TEXT);
}

// ── the file ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Sealed = { url: string; model: string; key: string | null };
type Shown = { url: string; host: string; model: string; keyLast4: string | null };
type Stored = {
  version: 1;
  enabled: boolean;
  shown: Shown | null;
  lastTest: { ms: number; at: string } | null;
  sealed: VaultEnvelope | null;
};
const EMPTY: Stored = { version: 1, enabled: false, shown: null, lastTest: null, sealed: null };

export type Draft = { url: string; model: string; key: string | null };

/** The setup a request described, checked. A blank key is `null`: the saved one is reused when the address is the same. */
export function parseDraft(body: unknown): Draft {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return { url: parseServiceAddress(input.url), model: parseModel(input.model), key: parseKey(input.apiKey) };
}

export function createVoiceService({
  file,
  keyFile,
  beforeWrite,
  fetch: request = globalThis.fetch,
  now = () => new Date(),
  warn = console.warn,
  testTimeoutMs = TEST_TIMEOUT_MS,
}: {
  file: string;
  keyFile: string;
  beforeWrite?: () => void;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  warn?: (message: string) => void;
  testTimeoutMs?: number;
}) {
  let cache: Stored | undefined;
  type Open = { state: "none" } | { state: "unreadable" } | { state: "ready"; setup: Sealed };
  let opened: Open | undefined;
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
      if (body === null) return (cache = structuredClone(EMPTY));
      const raw = JSON.parse(body) as Partial<Stored>;
      const shown =
        raw.shown &&
        typeof raw.shown.url === "string" &&
        typeof raw.shown.host === "string" &&
        typeof raw.shown.model === "string"
          ? {
              url: raw.shown.url,
              host: raw.shown.host,
              model: raw.shown.model,
              keyLast4: typeof raw.shown.keyLast4 === "string" ? raw.shown.keyLast4 : null,
            }
          : null;
      const lastTest =
        raw.lastTest && Number.isFinite(raw.lastTest.ms) && typeof raw.lastTest.at === "string"
          ? { ms: raw.lastTest.ms, at: raw.lastTest.at }
          : null;
      cache = { version: 1, enabled: raw.enabled === true && !!shown, shown, lastTest, sealed: raw.sealed ?? null };
    } catch {
      warn("Voice service: the saved setup couldn't be read, so it is ignored.");
      cache = structuredClone(EMPTY);
    }
    return cache;
  }

  /**
   * Opens the seal; one that is there but won't open (Kinbot moved to another computer) is "unreadable", never half used. A result
   * is cached only when no key replacement (`exclusive`) finished while it was worked out (see the room router's `openNow`).
   */
  async function openNow(): Promise<Open> {
    for (;;) {
      if (opened) return opened;
      const started = generation;
      const stored = read();
      let result: Open;
      if (!stored.sealed) result = { state: "none" as const };
      else {
        try {
          const sealed = decrypt(
            await loadOrCreateKey(keyFile, { create: false }),
            stored.sealed,
          ) as unknown as Partial<Sealed>;
          const key = parseKey(sealed.key);
          const setup: Sealed = { url: parseServiceAddress(sealed.url), model: parseModel(sealed.model), key };
          if (!setup.key && !isPrivateAddress(new URL(setup.url).hostname)) throw new Error("no key");
          result = { state: "ready" as const, setup };
        } catch {
          result = { state: "unreadable" as const };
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
  const open = async () => {
    await settled();
    return openNow();
  };

  async function write(next: Stored, nextOpened: Open) {
    beforeWrite?.();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    cache = next;
    opened = nextOpened;
  }

  const view = (): VoiceServiceView => {
    const stored = read();
    const shown = stored.shown;
    return {
      configured: !!shown,
      enabled: stored.enabled,
      url: shown?.url ?? null,
      host: shown?.host ?? null,
      model: shown?.model ?? null,
      keyLast4: shown?.keyLast4 ?? null,
      lastTest: stored.lastTest,
    };
  };

  /** The saved key, for the same address and nowhere else: another host is a new place for it. */
  async function keptKey(url: string, inQueue = false): Promise<string | null> {
    const current = await (inQueue ? openNow() : open());
    return current.state === "ready" && new URL(current.setup.url).origin === new URL(url).origin
      ? current.setup.key
      : null;
  }

  /** Calls the service as a draft describes it. Never throws for what the service did: that is a failed result. */
  async function test(draft: Draft): Promise<ServiceTestResult> {
    const key = draft.key ?? (await keptKey(draft.url));
    const host = new URL(draft.url).host;
    if (!key && !isPrivateAddress(new URL(draft.url).hostname))
      return { ok: false, kind: "key-missing", message: "Paste the service's key first." };
    const started = Date.now();
    try {
      await transcription(request, {
        url: draft.url,
        model: draft.model,
        key,
        wav: silentWav(),
        timeoutMs: testTimeoutMs,
      });
      return { ok: true, ms: Date.now() - started };
    } catch (error) {
      if (error instanceof ServiceFailureError)
        return {
          ok: false,
          kind: error.kind,
          message: error.message,
          ...(error.status ? { status: error.status } : {}),
        };
      return { ok: false, kind: "unreachable", message: `Couldn't reach ${host}.` };
    }
  }

  return {
    view,
    test,
    /** as the room router's `exclusive`: runs `work` between the writes queued, then forgets the cached setup. */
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
    /** Tests, and saves only when the service answered. The result says which. */
    async save(draft: Draft) {
      // The network test (up to 20 s) runs before the queue is taken: other writes, and a key replacement, don't wait behind it.
      const result = await test(draft);
      if (!result.ok) return { result, saved: false as const, service: view() };
      return serial(async () => {
        const key = draft.key ?? (await keptKey(draft.url, true));
        const sealed = encrypt(await loadOrCreateKey(keyFile), {
          url: draft.url,
          model: draft.model,
          key,
        } satisfies Sealed);
        const shown: Shown = {
          url: draft.url,
          host: new URL(draft.url).host,
          model: draft.model,
          keyLast4: last4(key),
        };
        await write(
          { version: 1, enabled: true, shown, lastTest: { ms: result.ms, at: now().toISOString() }, sealed },
          { state: "ready", setup: { url: draft.url, model: draft.model, key } },
        );
        return { result, saved: true as const, service: view() };
      });
    },
    /** Dictation uses the service, or goes back to this device. The setup and its key stay. */
    setEnabled(enabled: unknown) {
      return serial(async () => {
        if (typeof enabled !== "boolean") throw refuse("enabled must be true or false.");
        const stored = read();
        if (enabled && (!stored.shown || (await openNow()).state !== "ready"))
          throw httpError(409, "Set the service up first: Test & save.");
        await write({ ...stored, enabled }, await openNow());
        return view();
      });
    },
    remove() {
      return serial(async () => {
        await write(structuredClone(EMPTY), { state: "none" });
        return view();
      });
    },
    /** What the page needs to know before it records: whether the service is on and its setup opens. */
    async usable() {
      const stored = read();
      return stored.enabled && (await open()).state === "ready";
    },
    /** Transcribes one recording with the saved setup. `hint` is words from the bot's recent replies. */
    async transcribe(
      wav: Buffer,
      { mode, hint = [], lang }: { mode: DictationMode; hint?: readonly string[]; lang?: string },
    ): Promise<string> {
      const stored = read();
      const current = await open();
      if (!stored.enabled || current.state !== "ready") throw httpError(409, "The transcription service isn't set up.");
      if (!wav.length || wav.length > MAX_AUDIO_BYTES)
        throw httpError(413, "That recording is too long to transcribe.");
      const seconds = wavSeconds(wav);
      if (seconds === null) throw httpError(415, "That recording isn't a WAV file.");
      if (seconds > MAX_LIVE_MS / 1000) throw httpError(413, "That recording is longer than 5 minutes.");
      const base = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/.test(lang ?? "")
        ? lang!.split(/[-_]/)[0]!.toLowerCase()
        : null;
      const other = base && base !== "pt" && base !== "en" ? base : null;
      try {
        return await transcription(request, {
          url: current.setup.url,
          model: current.setup.model,
          key: current.setup.key,
          wav,
          // A language other than Portuguese or English (General › Voice language) is told as it is, with no term hint.
          language: other ?? serviceLanguage(mode),
          prompt: other ? undefined : dictationPrompt(mode, hint) || undefined,
          timeoutMs: TRANSCRIBE_TIMEOUT_MS,
        });
      } catch (error) {
        if (error instanceof ServiceFailureError) throw httpError(502, error.message);
        throw error;
      }
    },
    /** Takes the file away (tests and "start over"). */
    async wipe() {
      beforeWrite?.();
      await fs.rm(file, { force: true });
      cache = undefined;
      opened = undefined;
    },
  };
}
export type VoiceService = ReturnType<typeof createVoiceService>;
