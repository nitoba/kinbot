// (#304) What Kinbot knows of T3's local voices, shared by Settings › Voice and the Listen engine. It lives outside React,
// so a download goes on while the person leaves the page; while one runs, the list is read again every moment for the
// bytes on disk.
import { useSyncExternalStore } from "react";
import { readReplyVoices } from "../../../../shared/reply-voices.mts";
import { toast, useApp } from "../../store";
import { t } from "../i18n.ts";
import { readVoiceSettings } from "../voiceChat";
import { replyLanguage } from "./listen";
import { pickVoice, replyVoicesApi, ReplyVoicesError, type SynthesisModel } from "./replyVoices.ts";

export type VoiceDownload = {
  phase: "downloading" | "verifying" | "paused" | "failed";
  /** Bytes per second lately, for "2 min left". */
  rate: number | null;
  /** The voice whose button started it: its row shows the bar, the others of the model say they come with it. */
  voice: string | null;
};

export type ReplyVoicesState = {
  /** Nothing read yet. */
  loading: boolean;
  /** `unsupported`: this T3 has no local voices. `down`: T3 didn't answer. */
  problem: "unsupported" | "down" | null;
  models: SynthesisModel[] | null;
  downloads: Record<string, VoiceDownload>;
  /** Models being taken off the disk. */
  removing: Record<string, true>;
};

const POLL_MS = 700;
const EMPTY: ReplyVoicesState = { loading: true, problem: null, models: null, downloads: {}, removing: {} };

let state: ReplyVoicesState = EMPTY;
const listeners = new Set<() => void>();
const set = (patch: Partial<ReplyVoicesState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (state.loading && !reading) void refreshVoices();
  return () => listeners.delete(listener);
};

const running = new Set<string>();
const seen = new Map<string, { bytes: number; at: number }>();
let reading: Promise<void> | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;

/** Reads T3's voices again. Two calls at once share one read. */
export function refreshVoices(): Promise<void> {
  reading ??= (async () => {
    try {
      absorb(await replyVoicesApi.models());
    } catch (error) {
      const unsupported = error instanceof ReplyVoicesError && (error.status === 404 || error.status === 405);
      set({ loading: false, problem: unsupported ? "unsupported" : "down" });
    } finally {
      reading = null;
    }
  })();
  return reading;
}

function absorb(models: SynthesisModel[]) {
  const now = Date.now();
  const downloads = { ...state.downloads };
  const finished: string[] = [];
  for (const model of models) {
    const install = model.install;
    if (!install) continue;
    const own = downloads[model.id];
    if (install.state === "downloading" || install.state === "verifying") {
      const last = seen.get(model.id);
      const bytes = install.downloaded ?? 0;
      const rate =
        last && now > last.at && bytes > last.bytes
          ? ((bytes - last.bytes) * 1000) / (now - last.at)
          : (own?.rate ?? null);
      const smooth = own?.rate && rate ? own.rate * 0.67 + rate * 0.33 : rate;
      seen.set(model.id, { bytes, at: now });
      downloads[model.id] = { phase: install.state, rate: smooth, voice: own?.voice ?? null };
      running.add(model.id);
    } else if (install.state === "installed") {
      delete downloads[model.id];
      seen.delete(model.id);
      if (running.delete(model.id)) finished.push(model.id);
    } else if ((install.downloaded ?? 0) > 0 && (!own || own.phase === "downloading" || own.phase === "verifying")) {
      // Half on disk and nothing running: it stopped, and goes on from there.
      downloads[model.id] = { phase: "paused", rate: null, voice: own?.voice ?? null };
    }
  }
  set({ loading: false, problem: null, models, downloads });
  if (models.some((model) => model.install?.state === "downloading" || model.install?.state === "verifying"))
    schedule();
  for (const id of finished) {
    const voice = state.downloads[id]?.voice;
    const model = models.find((entry) => entry.id === id);
    toast(
      t("rv.toast.ready", { name: (voice && model?.voiceNames?.[voice]) || voiceWord(voice) || model?.name || id }),
    );
  }
}

const voiceWord = (voice: string | null | undefined) =>
  voice ? voice.replace(/^[a-z]{2}_/, "").replace(/^./, (letter) => letter.toUpperCase()) : null;

function schedule() {
  if (poll) return;
  poll = setTimeout(() => {
    poll = null;
    void refreshVoices();
  }, POLL_MS);
}

const patchDownload = (id: string, next: VoiceDownload | null) => {
  const downloads = { ...state.downloads };
  if (next) downloads[id] = next;
  else delete downloads[id];
  set({ downloads });
};

/** Downloads a model, for one of its voices (or goes on with one that stopped). */
export async function downloadVoice(model: string, voice: string | null = null) {
  const keep = state.downloads[model]?.voice ?? voice;
  patchDownload(model, { phase: "downloading", rate: null, voice: keep });
  running.add(model);
  schedule();
  try {
    await replyVoicesApi.download(model);
  } catch {
    await refreshVoices();
    const install = state.models?.find((entry) => entry.id === model)?.install;
    // The request ended, but T3 goes on (a long download outlives one request): the reads follow it to its end.
    if (install?.state === "downloading" || install?.state === "verifying") return;
    running.delete(model);
    patchDownload(model, { phase: "failed", rate: null, voice: keep });
  } finally {
    seen.delete(model);
    await refreshVoices();
  }
}

/** Stops a download; what is on disk stays for "Continue". */
export async function stopVoiceDownload(model: string) {
  running.delete(model);
  patchDownload(model, { phase: "paused", rate: null, voice: state.downloads[model]?.voice ?? null });
  await replyVoicesApi.cancel(model).catch(() => undefined);
  await refreshVoices();
}

/** Takes a model off the disk, every voice in it. */
export async function removeVoiceModel(model: string) {
  set({ removing: { ...state.removing, [model]: true } });
  try {
    await replyVoicesApi.remove(model);
    patchDownload(model, null);
  } catch {
    toast(t("rv.err.remove"));
  } finally {
    const removing = { ...state.removing };
    delete removing[model];
    set({ removing });
    await refreshVoices();
  }
}

export function useReplyVoices(): ReplyVoicesState {
  return useSyncExternalStore(subscribe, () => state);
}

/** For code outside React (the Listen engine): the latest read, after one read if there was none. */
export async function replyVoicesNow(): Promise<ReplyVoicesState> {
  if (state.loading || reading || state.problem === "down") await refreshVoices();
  return state;
}

/** Forgets everything read (another sign-in, a test). */
export function forgetReplyVoices() {
  if (poll) clearTimeout(poll);
  poll = null;
  seen.clear();
  running.clear();
  set(EMPTY);
}

/** (#304) The local voice that would read this bot's reply ("Dora"), or null when the browser's would. */
export function useVoiceName(bot: string | null, text: string): string | null {
  const now = useReplyVoices();
  const saved = useApp((app) => app.settings?.replyVoices);
  if (now.problem || !now.models) return null;
  const language = replyLanguage(
    text,
    readVoiceSettings(),
    typeof navigator !== "undefined" ? navigator.language : "en-US",
  );
  const pick = pickVoice(now.models, readReplyVoices(saved), bot, language);
  return pick.kind === "local" ? pick.voice.name : null;
}
