// Local dictation: T3 Code's speech models (T3 0.1.16 and later), read and managed from Kinbot. T3 keeps the models on its
// computer and shares them with its own window, so choosing or removing one here changes T3 too. Older T3s answer these
// routes with 404: the caller then keeps today's dictation (the browser), never breaks.
//   GET  /api/voice/status                    the active model, the machine's tier, whether it is loaded
//   GET  /api/voice/models?benchmarks=1       every model, its state, and how well and fast it writes per language
//   POST /api/voice/models/download {modelId} resolves when it is done ({cancelled: true} when stopped); `.part` files stay,
//                                             so the next download goes on from where it stopped
//   POST /api/voice/models/cancel|select|remove {modelId}, /prepare (load it), /unload
// This file has no React: the store is useVoiceModels.ts.
import { t } from "../i18n.ts";

export type VoiceModelState = "downloadable" | "downloading" | "verifying" | "installed";
export type Tier = "cpu" | "accelerated";

export type VoiceScore = { grade: string; errorPercent: number };
export type VoiceModel = {
  id: string;
  name: string;
  description?: string;
  /** Bytes on disk once downloaded. */
  size: number;
  languages: string[];
  recommended?: boolean;
  supportsStreaming?: boolean;
  supportsLanguageDetection?: boolean;
  supportsTranslation?: boolean;
  active?: boolean;
  state: VoiceModelState;
  /** Bytes already on disk while it downloads, or left from a download that stopped. */
  downloaded?: number;
  linkedFrom?: string;
  benchmark?: {
    accuracy?: Record<string, VoiceScore | undefined>;
    secondsPer30s?: Partial<Record<Tier, number | null>>;
  };
};

export type VoiceStatus = {
  supported: boolean;
  reason?: string;
  state?: "missing-model" | "ready" | "transcribing";
  modelId?: string | null;
  model?: string;
  size?: number;
  languages?: string[];
  supportsStreaming?: boolean;
  benchmarkTier?: Tier;
  modelLoadState?: "unloaded" | "loaded" | "busy";
};

/** The time (seconds to write 30 s of speech) under which a model "answers at once", and over which it is heavy. */
export const FAST_SECONDS = 5;
export const HEAVY_SECONDS = 20;
/** The most a model may get wrong and still be "the lightest" worth having. */
export const LIGHT_ERROR = 10;

export const tierOf = (status: VoiceStatus | null | undefined): Tier => status?.benchmarkTier ?? "cpu";

/** How long the model takes on this machine for 30 s of speech, or null when T3 has no figure for its tier. */
export function secondsOf(model: VoiceModel, tier: Tier): number | null {
  const seconds = model.benchmark?.secondsPer30s?.[tier];
  return typeof seconds === "number" && Number.isFinite(seconds) ? seconds : null;
}

/** How well it writes this language, or null when it doesn't speak it or nobody measured. */
export function scoreOf(model: VoiceModel, language: string): VoiceScore | null {
  const score = model.benchmark?.accuracy?.[language];
  return score && typeof score.errorPercent === "number" ? score : null;
}

export const speaks = (model: VoiceModel, language: string) =>
  language === "auto" || model.languages.includes(language) || !!scoreOf(model, language);

/** "Pesado": slower than 20 s for 30 s of speech here, or nobody measured it on this kind of machine. */
export const isHeavy = (model: VoiceModel, tier: Tier) => {
  const seconds = secondsOf(model, tier);
  return seconds === null || seconds > HEAVY_SECONDS;
};

export type Picks = { best?: VoiceModel; lightest?: VoiceModel; precise?: VoiceModel };
export type PickKind = keyof Picks;

/**
 * Kinbot's own "Recomendado", by the dictation language (not T3's flag). Three different models:
 * the best answers within 5 s and gets the least wrong; the lightest is the smallest that gets under 10% wrong;
 * the most precise gets the least wrong within 20 s.
 */
export function recommend(models: readonly VoiceModel[], language: string, tier: Tier): Picks {
  const measured = models.filter((model) => scoreOf(model, language) && secondsOf(model, tier) !== null);
  const error = (model: VoiceModel) => scoreOf(model, language)!.errorPercent;
  const within = (limit: number) => measured.filter((model) => secondsOf(model, tier)! <= limit);
  const taken = new Set<string>();
  const first = (list: VoiceModel[], order: (a: VoiceModel, b: VoiceModel) => number) => {
    const found = list.filter((model) => !taken.has(model.id)).toSorted(order)[0];
    if (found) taken.add(found.id);
    return found;
  };
  const bySize = (a: VoiceModel, b: VoiceModel) => a.size - b.size || error(a) - error(b);
  const byError = (a: VoiceModel, b: VoiceModel) => error(a) - error(b) || a.size - b.size;
  const best = first(within(FAST_SECONDS), byError);
  const lightest = first(
    measured.filter((model) => error(model) < LIGHT_ERROR),
    bySize,
  );
  const precise = first(within(HEAVY_SECONDS), byError);
  return { best, lightest, precise };
}

export type SortBy = "grade" | "speed" | "size";

/** The other models, for the list under the three picks: the ones that speak the language first. */
export function sortModels(models: readonly VoiceModel[], by: SortBy, language: string, tier: Tier) {
  const error = (model: VoiceModel) => scoreOf(model, language)?.errorPercent ?? Infinity;
  const seconds = (model: VoiceModel) => secondsOf(model, tier) ?? Infinity;
  const order = {
    grade: (a: VoiceModel, b: VoiceModel) => error(a) - error(b) || seconds(a) - seconds(b),
    speed: (a: VoiceModel, b: VoiceModel) => seconds(a) - seconds(b) || error(a) - error(b),
    size: (a: VoiceModel, b: VoiceModel) => a.size - b.size || error(a) - error(b),
  }[by];
  return models.toSorted(
    (a, b) => Number(!speaks(a, language)) - Number(!speaks(b, language)) || order(a, b) || a.name.localeCompare(b.name),
  );
}

/** Finds a model by its name, id or what it is good at, ignoring case and accents. */
export function matchesModel(model: VoiceModel, query: string) {
  const fold = (text: string) =>
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  const haystack = fold(`${model.name} ${model.id} ${model.description ?? ""}`);
  return words.every((word) => haystack.includes(word));
}

/** How much of the speed tape is lit: a model that writes 30 s at once fills it, one that takes 30 s lights almost none. */
export function tapeFill(seconds: number | null) {
  if (seconds === null) return 0;
  return Math.min(1, Math.max(0.04, 1 - Math.sqrt(Math.max(0, seconds) / 30)));
}

/** The family of a grade, for its colour: A is good, B fine, C weak, D and below bad. */
export function gradeTone(grade: string | null | undefined): "a" | "b" | "c" | "d" | "none" {
  const letter = grade?.trim()[0]?.toUpperCase();
  return letter === "A" ? "a" : letter === "B" ? "b" : letter === "C" ? "c" : letter ? "d" : "none";
}

/** How much of the ring a grade fills: A+ almost all of it, a step less for each step down. */
export function gradeArc(grade: string | null | undefined) {
  const tone = gradeTone(grade);
  if (tone === "none") return 0;
  const base = { a: 0.86, b: 0.7, c: 0.52, d: 0.34 }[tone];
  const sign = grade!.trim().slice(1);
  return base + (sign === "+" ? 0.08 : sign === "-" || sign === "−" ? -0.06 : 0);
}

/** "740 MB", "1,7 GB": decimal units, as T3 and a disk say them, in the app's language. */
export function formatBytes(bytes: number, locale?: string) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit >= 3 && value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${units[unit]}`;
}

/** "1,3 s", "27,6 s". */
export const formatSeconds = (seconds: number, locale?: string) =>
  `${seconds.toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: seconds < 100 ? 1 : 0 })} s`;

/** "95,8%": what is left of the error. */
export const formatAccuracy = (score: VoiceScore, locale?: string) =>
  `${(100 - score.errorPercent).toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`;

/** How far a download has got, 0 to 100. */
export const progressOf = (model: Pick<VoiceModel, "size" | "downloaded">) =>
  model.size > 0 ? Math.min(100, Math.max(0, ((model.downloaded ?? 0) / model.size) * 100)) : 0;

/** Minutes left, from the bytes per second it went at lately, or null before there is a rate. */
export function minutesLeft(model: Pick<VoiceModel, "size" | "downloaded">, bytesPerSecond: number | null) {
  if (!bytesPerSecond || bytesPerSecond <= 0) return null;
  const left = Math.max(0, model.size - (model.downloaded ?? 0));
  return Math.max(1, Math.ceil(left / bytesPerSecond / 60));
}

// ── The routes ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A route that failed: `status` 404 means this T3 has no local models (older than 0.1.16). */
export class VoiceModelsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null = null,
  ) {
    super(message);
  }
}

/** Not enough room on the disk, from what T3 said. */
export const noSpace = (error: unknown) =>
  error instanceof VoiceModelsError &&
  (error.reason === "insufficient_disk_space" || /no space|disk space|ENOSPC|insufficient/i.test(error.message));

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/t3/api/voice${path}`, {
      ...init,
      headers: {
        "x-t3-orchestration-protocol": "2",
        ...(init.body ? { "content-type": "application/json" } : null),
        ...init.headers,
      },
    });
  } catch {
    throw new VoiceModelsError(t("dm.err.unreachable"), 0);
  }
  const body: any = await res.json().catch(() => null);
  if (!res.ok) {
    const reason = typeof body?.reason === "string" ? body.reason : null;
    const message = typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : "";
    throw new VoiceModelsError(message || t("dm.err.http", { status: res.status }), res.status, reason);
  }
  return body as T;
}

const post = <T = unknown>(path: string, modelId?: string, signal?: AbortSignal) =>
  call<T>(path, { method: "POST", body: JSON.stringify(modelId ? { modelId } : {}), signal });

export const voiceModelsApi = {
  status: (signal?: AbortSignal) => call<VoiceStatus>("/status", { signal }),
  models: (signal?: AbortSignal) =>
    call<{ models: VoiceModel[] }>("/models?benchmarks=1", { signal }).then((body) =>
      Array.isArray(body?.models) ? body.models : [],
    ),
  download: (modelId: string) => post<{ cancelled?: boolean } | null>("/models/download", modelId),
  cancel: (modelId: string) => post("/models/cancel", modelId),
  select: (modelId: string) => post("/models/select", modelId),
  remove: (modelId: string) => post("/models/remove", modelId),
  prepare: () => post("/models/prepare"),
  /** Free bytes on the disk the models go to (Kinbot's gateway; null when it can't tell). */
  disk: () =>
    fetch("/api/voice/disk")
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (typeof body?.free === "number" ? body.free : null))
      .catch(() => null as number | null),
};
