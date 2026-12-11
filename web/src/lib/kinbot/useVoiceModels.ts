// What Kinbot knows of T3's speech models, shared by Settings › Voice, the models dialog and the composer's offer. It lives
// outside React, so a download goes on when the dialog closes (and Settings shows its bar): while one runs, the list is
// read again every moment for the bytes on disk.
import { useSyncExternalStore } from "react";
import { toast } from "../../store";
import { t } from "../i18n.ts";
import { noSpace, voiceModelsApi, VoiceModelsError, type VoiceModel, type VoiceStatus } from "./voiceModels.ts";

/** What a download is doing. `paused`: stopped by the person (or left half-done), it goes on from there. */
export type DownloadPhase = "downloading" | "verifying" | "paused" | "failed" | "no-space";
export type Download = {
  phase: DownloadPhase;
  /** Bytes per second lately, for "2 min left". */
  rate: number | null;
  /** Bytes the disk is short of, when it ran out. */
  short?: number;
};
/** A change the person asked for that is under way, or that failed. */
export type Pending = "selecting" | "removing" | "remove-failed";

export type VoiceModelsState = {
  /** Nothing read yet. */
  loading: boolean;
  /** `unsupported`: this T3 has no local models. `down`: T3 didn't answer. */
  problem: "unsupported" | "down" | null;
  status: VoiceStatus | null;
  models: VoiceModel[] | null;
  downloads: Record<string, Download>;
  pending: Record<string, Pending>;
  /** Free bytes where the models go, when the gateway can tell. */
  free: number | null;
  /** The active model was there before, and T3 removed it (its own window). */
  lostActive: VoiceModel | null;
};

const POLL_MS = 700;

let state: VoiceModelsState = {
  loading: true,
  problem: null,
  status: null,
  models: null,
  downloads: {},
  pending: {},
  free: null,
  lostActive: null,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<VoiceModelsState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  if (state.loading && !reading) void refresh();
  return () => listeners.delete(listener);
};

/** Downloads seen running. Their end is noticed by whichever comes first: T3's answer to the download, or a read that finds
 * the model installed (the answer can be lost: a reload, the gateway giving up on a long request). */
const running = new Set<string>();
/** Bytes on disk at the last two reads, per model being downloaded: the rate. */
const seen = new Map<string, { bytes: number; at: number }>();
let reading: Promise<void> | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;

/** Reads T3's status and models again. Two calls at once share one read. */
export function refresh(): Promise<void> {
  reading ??= (async () => {
    try {
      const [status, models, free] = await Promise.all([
        voiceModelsApi.status(),
        voiceModelsApi.models(),
        voiceModelsApi.disk(),
      ]);
      absorb(status, models, free);
    } catch (error) {
      const unsupported = error instanceof VoiceModelsError && (error.status === 404 || error.status === 405);
      set({ loading: false, problem: unsupported ? "unsupported" : "down" });
    } finally {
      reading = null;
    }
  })();
  return reading;
}

function absorb(status: VoiceStatus, models: VoiceModel[], free: number | null) {
  const before = state.models?.find((model) => model.active && model.state === "installed");
  const now = Date.now();
  const downloads = { ...state.downloads };
  const finished: string[] = [];
  for (const model of models) {
    const own = downloads[model.id];
    if (model.state === "downloading" || model.state === "verifying") {
      const last = seen.get(model.id);
      const bytes = model.downloaded ?? 0;
      const rate =
        last && now > last.at && bytes > last.bytes
          ? ((bytes - last.bytes) * 1000) / (now - last.at)
          : (own?.rate ?? null);
      // A smooth rate: the last read counts for a third.
      const smooth = own?.rate && rate ? own.rate * 0.67 + rate * 0.33 : rate;
      seen.set(model.id, { bytes, at: now });
      downloads[model.id] = { phase: model.state, rate: smooth };
      running.add(model.id);
    } else if (model.state === "installed") {
      delete downloads[model.id];
      seen.delete(model.id);
      if (running.delete(model.id)) finished.push(model.id);
    } else if ((model.downloaded ?? 0) > 0 && (!own || own.phase === "downloading" || own.phase === "verifying")) {
      // Half on disk and nothing running: it stopped, and goes on from there.
      downloads[model.id] = { phase: "paused", rate: null };
    }
  }
  const lost =
    before &&
    !models.some((model) => model.id === before.id && model.state === "installed") &&
    !state.pending[before.id]
      ? before
      : state.lostActive;
  set({ loading: false, problem: null, status, models, downloads, free, lostActive: lost ?? null });
  if (models.some((model) => model.state === "downloading" || model.state === "verifying")) schedule();
  for (const id of finished) void completed(id);
}

/** A download ended well: say so, and with no model in use yet (the very first one) it becomes the one in use. */
async function completed(id: string) {
  toast(t("dm.toast.ready", { name: named(id) }));
  if (!state.models?.some((model) => model.active && model.state === "installed")) await select(id, { quiet: true });
}

function schedule() {
  if (poll) return;
  poll = setTimeout(() => {
    poll = null;
    void refresh();
  }, POLL_MS);
}

const named = (id: string) => state.models?.find((model) => model.id === id)?.name ?? id;
const patchDownload = (id: string, next: Download | null) => {
  const downloads = { ...state.downloads };
  if (next) downloads[id] = next;
  else delete downloads[id];
  set({ downloads });
};
const patchPending = (id: string, next: Pending | null) => {
  const pending = { ...state.pending };
  if (next) pending[id] = next;
  else delete pending[id];
  set({ pending });
};

/** Downloads a model (or goes on with one that stopped). The very first one becomes the one in use by itself. */
export async function download(id: string) {
  patchDownload(id, { phase: "downloading", rate: null });
  set({ lostActive: null });
  running.add(id);
  schedule();
  try {
    const answer = await voiceModelsApi.download(id);
    if (answer && answer.cancelled) {
      running.delete(id);
      patchDownload(id, { phase: "paused", rate: null });
    }
  } catch (error) {
    await refresh();
    const model = state.models?.find((item) => item.id === id);
    // The request ended, but T3 goes on (a long download outlives one request): the reads follow it to its end.
    if (model?.state === "downloading" || model?.state === "verifying") return;
    running.delete(id);
    const short =
      model && state.free !== null ? Math.max(0, model.size - (model.downloaded ?? 0) - state.free) : undefined;
    patchDownload(id, noSpace(error) ? { phase: "no-space", rate: null, short } : { phase: "failed", rate: null });
  } finally {
    seen.delete(id);
    await refresh();
  }
}

/** Stops a download; what is on disk stays for "Continue". */
export async function stopDownload(id: string) {
  running.delete(id);
  patchDownload(id, { phase: "paused", rate: null });
  await voiceModelsApi.cancel(id).catch(() => undefined);
  await refresh();
}

/** Makes it the model dictation uses (here and in T3). */
export async function select(id: string, { quiet = false } = {}) {
  patchPending(id, "selecting");
  try {
    await voiceModelsApi.select(id);
    if (!quiet) toast(t("dm.toast.using", { name: named(id) }));
  } catch (error) {
    toast(error instanceof Error ? error.message : t("dm.err.select"));
  } finally {
    patchPending(id, null);
    await refresh();
  }
}

/** Takes it off the disk. Removing the one in use sends dictation back to the browser until another is chosen. */
export async function remove(id: string) {
  const name = named(id);
  patchPending(id, "removing");
  try {
    await voiceModelsApi.remove(id);
    patchPending(id, null);
    patchDownload(id, null);
    toast(t("dm.toast.removed", { name }));
  } catch {
    patchPending(id, "remove-failed");
  } finally {
    await refresh();
  }
}

export const forgetLost = () => set({ lostActive: null });

/** Forgets everything read (another sign-in, a test): the next reader reads T3 again. */
export function forgetVoiceModels() {
  if (poll) clearTimeout(poll);
  poll = null;
  seen.clear();
  running.clear();
  set({
    loading: true,
    problem: null,
    status: null,
    models: null,
    downloads: {},
    pending: {},
    free: null,
    lostActive: null,
  });
}

/** Loads the active model, so the first words don't wait for it. Never fails. */
export const prepare = () => voiceModelsApi.prepare().catch(() => undefined);

export function useVoiceModels(): VoiceModelsState {
  return useSyncExternalStore(subscribe, () => state);
}

/** For code outside React (the microphone): the latest read, after one read if there was none. */
export async function voiceModelsNow(): Promise<VoiceModelsState> {
  if (state.loading || reading) await refresh();
  return state;
}

export const activeModel = (now: VoiceModelsState) =>
  now.models?.find((model) => model.active && model.state === "installed") ?? null;
