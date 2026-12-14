// (#304) The voices that read the replies, from T3 Code's local speech synthesis (T3 0.1.16 and later). T3 keeps the
// models on its computer and shares them with its own window; the text goes from this page to the gateway and from there to
// T3 on the same computer, and the audio comes back. Nothing goes to the internet but the one-time download of a model.
//   GET  /api/voice/synthesis/local/models             every model, its voices and languages, and what is on disk
//   POST /api/voice/synthesis/local/models/download    {modelId} answers when it is done; poll the list for the bytes
//   POST /api/voice/synthesis/local/models/cancel|remove {modelId}
//   POST /api/voice/synthesis/local/prepare            {model} loads it, so the first words don't wait
//   POST /api/voice/synthesis/local/stream             {text, model, voice, speed, language} → {token}
//   GET  /api/voice/synthesis/audio?token=…            the speech, as MP3 while it is made
// Older T3s answer 404: the browser's voice keeps reading, as before. This file has no React: the store is
// useReplyVoices.ts.
import { chosenVoice, type ReplyVoices, type VoiceRef } from "../../../../shared/reply-voices.mts";

export type SynthesisInstall = {
  state: "downloadable" | "downloading" | "verifying" | "installed";
  /** Bytes on disk once downloaded. */
  size: number;
  /** Bytes already on disk while it downloads, or left from a download that stopped. */
  downloaded?: number;
  linkedFrom?: string;
};
export type SynthesisModel = {
  id: string;
  name: string;
  description?: string;
  voices: string[];
  voiceNames?: Record<string, string>;
  languages?: string[];
  recommended?: boolean;
  install?: SynthesisInstall;
};

/** Small models that sound natural on any computer, with a licence that lets anyone use them. Kokoro (Apache 2.0) first:
 * its Brazilian voices are the best of the small ones; Kyutai's Pocket TTS (CC BY 4.0) has one model per language. */
export const SMALL_MODELS = ["kokoro-82m", "pocket-tts-"] as const;
const isSmall = (id: string) =>
  SMALL_MODELS.some((prefix) => id === prefix || (prefix.endsWith("-") && id.startsWith(prefix)));
const rank = (id: string) => {
  const found = SMALL_MODELS.findIndex((prefix) => id === prefix || (prefix.endsWith("-") && id.startsWith(prefix)));
  return found < 0 ? SMALL_MODELS.length : found;
};

/** Kokoro names a voice by its language and kind: "pf_dora" is a Brazilian woman, "am_adam" an American man. */
const KOKORO_LANGUAGE: Record<string, string> = {
  a: "en-US",
  b: "en-GB",
  e: "es",
  f: "fr",
  h: "hi",
  i: "it",
  p: "pt-BR",
  j: "ja",
  z: "zh",
};
/** Pocket TTS's voices, the same in every language. */
const POCKET_KIND: Record<string, "female" | "male"> = {
  alba: "female",
  anna: "female",
  eve: "female",
  jane: "female",
  charles: "male",
  george: "male",
  michael: "male",
  paul: "male",
};

export type ReplyVoice = {
  /** "kokoro-82m/pf_dora". */
  key: string;
  model: string;
  voice: string;
  /** "Dora". */
  name: string;
  /** The language it reads in, as a tag: "pt-BR", "pt". */
  language: string;
  kind: "female" | "male" | null;
  /** The model's download, shared by every voice in it. */
  install: SynthesisInstall;
  modelName: string;
  /** One of the small models Kinbot offers to download. */
  small: boolean;
};

export const keyOf = (ref: { model: string; voice: string }) => `${ref.model}/${ref.voice}`;
const base = (tag: string) => tag.split(/[-_]/)[0]!.toLowerCase();
const words = (id: string) =>
  id
    .replace(/^[a-z]{2}_/, "")
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

/** What a voice of a model is: its name, language and kind. Null when it doesn't read in `language`. */
export function describeVoice(model: SynthesisModel, voice: string, language: string): ReplyVoice | null {
  const want = base(language);
  let tag: string | null = null;
  let kind: ReplyVoice["kind"] = null;
  if (model.id === "kokoro-82m") {
    tag = KOKORO_LANGUAGE[voice[0] ?? ""] ?? null;
    kind = voice[1] === "f" ? "female" : voice[1] === "m" ? "male" : null;
  } else {
    const languages = model.languages ?? [];
    // A model of one language reads in it; one of many can't say which a voice is meant for, so it says the one asked.
    tag = languages.length === 1 ? languages[0]! : languages.some((code) => base(code) === want) ? want : null;
    kind = model.id.startsWith("pocket-tts-") ? (POCKET_KIND[voice.toLowerCase()] ?? null) : null;
  }
  if (!tag || base(tag) !== want) return null;
  return {
    key: keyOf({ model: model.id, voice }),
    model: model.id,
    voice,
    name: model.voiceNames?.[voice] ?? words(voice),
    language: tag,
    kind,
    install: model.install ?? { state: "downloadable", size: 0 },
    modelName: model.name,
    small: isSmall(model.id),
  };
}

/**
 * The voices Settings lists for a language: every voice of the small models that reads in it, and of any other model
 * already on disk (one the owner got in T3's own window). Downloaded first, then Kokoro, then the rest by model.
 */
export function voicesFor(models: readonly SynthesisModel[], language: string): ReplyVoice[] {
  const out: ReplyVoice[] = [];
  for (const model of models) {
    if (!listable(model)) continue;
    for (const voice of model.voices) {
      const found = describeVoice(model, voice, language);
      if (found) out.push(found);
    }
  }
  const ready = (voice: ReplyVoice) => (voice.install.state === "installed" ? 0 : 1);
  return out.toSorted(
    (a, b) =>
      ready(a) - ready(b) ||
      rank(a.model) - rank(b.model) ||
      a.model.localeCompare(b.model) ||
      // Brazilian Portuguese before Portugal's, the asked region before the others
      Number(b.language === language) - Number(a.language === language),
  );
}

const listable = (model: SynthesisModel) => isSmall(model.id) || model.install?.state === "installed";

/** The languages a model's voices read in, as codes ("pt"). */
function languagesOf(model: SynthesisModel): string[] {
  if (model.id !== "kokoro-82m") return (model.languages ?? []).map(base);
  return model.voices.flatMap((voice) => {
    const tag = KOKORO_LANGUAGE[voice[0] ?? ""];
    return tag ? [base(tag)] : [];
  });
}

/**
 * The languages the owner reads in, most wanted first and each once: the ones given (the voice language, the app's, the
 * browser's), then Brazilian Portuguese, then English, as the browser's own voices are sorted.
 */
export function preferredLanguages(tags: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const tag of [...tags, "pt-BR", "en-US"]) {
    const clean = tag?.trim().replace("_", "-");
    if (clean && !out.some((seen) => base(seen) === base(clean))) out.push(clean);
  }
  return out;
}

/**
 * Every voice Settings lists, in every language T3's models read: the `preferred` languages first, in their order, then
 * the others by code; inside a language as voicesFor sorts it. A voice of a model of many languages is listed once, under
 * the first of them.
 */
export function voiceList(models: readonly SynthesisModel[], preferred: readonly string[]): ReplyVoice[] {
  const spoken = new Set(models.filter(listable).flatMap(languagesOf));
  const wanted = preferred.filter((tag) => spoken.has(base(tag)));
  const others = [...spoken].filter((code) => !preferred.some((tag) => base(tag) === code)).toSorted();
  const seen = new Set<string>();
  const out: ReplyVoice[] = [];
  for (const language of [...wanted, ...others])
    for (const voice of voicesFor(models, language)) {
      if (seen.has(voice.key)) continue;
      seen.add(voice.key);
      out.push(voice);
    }
  return out;
}

/** True when a voice reads in the language of `tag` ("pt-BR" and "pt" are the same). */
export const speaks = (voice: ReplyVoice, tag: string) => base(voice.language) === base(tag);

export type ReadyVoice = ReplyVoice & { install: SynthesisInstall & { state: "installed" } };
/** On the computer, ready to read. (A narrow type, so a voice that isn't stays a voice.) */
export const installed = (voice: ReplyVoice | null | undefined): voice is ReadyVoice =>
  voice?.install.state === "installed";

/** Finds a chosen voice in the models, in any language. */
export function findVoice(models: readonly SynthesisModel[], ref: VoiceRef | null | undefined): ReplyVoice | null {
  if (!ref || ref === "browser") return null;
  const model = models.find((entry) => entry.id === ref.model);
  if (!model || !model.voices.includes(ref.voice)) return null;
  const languages =
    model.id === "kokoro-82m" ? [KOKORO_LANGUAGE[ref.voice[0] ?? ""] ?? "en"] : (model.languages ?? ["en"]);
  for (const language of languages) {
    const found = describeVoice(model, ref.voice, language);
    if (found) return found;
  }
  return null;
}

/** What reads a reply. `lost`: the chosen voice is no longer on the computer, so the browser's reads until it is back. */
export type VoicePick =
  | { kind: "local"; voice: ReplyVoice }
  | { kind: "browser"; lost: ReplyVoice | null; reason: "chosen" | "none" | "lost" | "language" };

/**
 * The voice for a bot's reply in `language`. The bot's own, else the one for all; with no choice, the first downloaded
 * voice for the language. A chosen voice that doesn't read the reply's language (a Portuguese voice and an English reply)
 * gives way to a downloaded one that does, else to the browser's.
 */
export function pickVoice(
  models: readonly SynthesisModel[] | null,
  voices: ReplyVoices,
  bot: string | null | undefined,
  language: string,
): VoicePick {
  const chosen = chosenVoice(voices, bot);
  if (chosen === "browser") return { kind: "browser", lost: null, reason: "chosen" };
  const list = models ?? [];
  const ready = voicesFor(list, language).filter(installed);
  if (chosen) {
    const found = findVoice(list, chosen);
    if (!installed(found)) return { kind: "browser", lost: found, reason: "lost" };
    if (base(found.language) === base(language)) return { kind: "local", voice: found };
    return ready[0] ? { kind: "local", voice: ready[0] } : { kind: "browser", lost: null, reason: "language" };
  }
  return ready[0] ? { kind: "local", voice: ready[0] } : { kind: "browser", lost: null, reason: "none" };
}

// ── The routes ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A route that failed: `status` 404 means this T3 has no local voices (older than 0.1.16). */
export class ReplyVoicesError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** T3's limits for a request to speak. */
export const MAX_SPOKEN = 32_000;
export const MIN_SPEED = 0.7;
export const MAX_SPEED = 1.5;

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/t3/api/voice/synthesis${path}`, {
      ...init,
      headers: {
        "x-t3-orchestration-protocol": "2",
        ...(init.body ? { "content-type": "application/json" } : null),
        ...init.headers,
      },
    });
  } catch {
    throw new ReplyVoicesError("unreachable", 0);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : "";
    throw new ReplyVoicesError(message || `HTTP ${res.status}`, res.status);
  }
  return body as T;
}

const post = <T = unknown>(path: string, body: unknown) =>
  call<T>(path, { method: "POST", body: JSON.stringify(body) });

export const replyVoicesApi = {
  models: () =>
    call<{ models?: SynthesisModel[] }>("/local/models").then((body) =>
      Array.isArray(body?.models)
        ? body.models.filter((model) => typeof model?.id === "string" && Array.isArray(model.voices))
        : [],
    ),
  download: (modelId: string) => post<{ models?: SynthesisModel[] } | null>("/local/models/download", { modelId }),
  cancel: (modelId: string) => post("/local/models/cancel", { modelId }),
  remove: (modelId: string) => post("/local/models/remove", { modelId }),
  prepare: (model: string) => post("/local/prepare", { model }).catch(() => undefined),
  /** Starts speaking; the audio is read from `audioUrl(token)`. */
  stream: (request: { text: string; model: string; voice: string; speed: number; language: string }) =>
    post<{ token?: unknown }>("/local/stream", {
      ...request,
      text: request.text.slice(0, MAX_SPOKEN),
      speed: Math.min(MAX_SPEED, Math.max(MIN_SPEED, request.speed)),
      language: base(request.language),
    }).then((body) => {
      if (typeof body?.token !== "string" || !body.token) throw new ReplyVoicesError("no token", 502);
      return body.token;
    }),
};

export const audioUrl = (token: string) => `/t3/api/voice/synthesis/audio?token=${encodeURIComponent(token)}`;
