// The app's client for the gateway's providers API and the store that holds its answer (docs/design/ROUND-APP.md,
// R3; the routes are docs/internals.md "Providers API"). One list, `useProviders`, fed by `GET /api/providers` and kept live by the
// SSE at `/api/providers/events` while something on screen watches it (`useWatchProviders`). A task's own events replace
// that provider's `task`; the `providers` event (on connect and when a task succeeded) replaces the list, and when it says
// something new about who can run, whoever registered with `onProvidersChanged` re-reads T3's models.
import { useEffect } from "react";
import { create } from "zustand";
import { apiRequest } from "../api";
import {
  keepRunning,
  sameStates,
  withTask,
  type ProviderEvent,
  type ProviderInfo,
  type ProviderTask,
} from "./providersModel";
import { openEventSource } from "../pageKey.ts";
import { t } from "../i18n.ts";

type Store = {
  /** Null until the gateway has answered once: nothing is hidden from a picker before that. */
  list: ProviderInfo[] | null;
  /** The last reason the list couldn't be read; cleared by the next answer. */
  error: string | null;
  /** The task a request has asked the gateway for and not heard back on, by provider: the dialog says "starting". */
  asking: Record<string, "install" | "sign-in" | undefined>;
};

export const useProviders = create<Store>(() => ({ list: null, error: null, asking: {} }));

export const providerStates = () => useProviders.getState().list;

// ---------- reading ----------

let changed: (() => void) | null = null;
/** Called when the list says something new about who can run (signed in, installed, turned on). One listener. */
export function onProvidersChanged(listener: (() => void) | null) {
  changed = listener;
}

/**
 * Puts a whole list in the store; `whole` is the gateway's answer on a connection that just began, which is its whole
 * word: a task the page holds and the list doesn't have is gone (the gateway restarted, or the stream was out longer than
 * it keeps a task), so it isn't held on to.
 */
export function setProviders(fresh: ProviderInfo[], whole = false) {
  const before = useProviders.getState().list;
  const list = whole ? fresh : keepRunning(fresh, before);
  useProviders.setState({ list, error: null });
  if (before && !sameStates(before, list)) changed?.();
}

/** Set when the stream (re)opens after the first time: the next `providers` list is the whole word. */
let renewed = false;
let opened = false;

/** How many task events each provider has had: a request's own answer is older than any event that came while it was out. */
const heard = new Map<string, number>();

/** The gateway's answer to one task's change. */
export function receive(event: ProviderEvent) {
  if (event.type === "providers") {
    const whole = renewed;
    renewed = false;
    return setProviders(event.providers, whole);
  }
  heard.set(event.id, (heard.get(event.id) ?? 0) + 1);
  useProviders.setState((state) => ({ list: withTask(state.list, event.id, event.task) }));
  // The list says what is true now: ask for it as soon as a task succeeded, in case the event for it is late.
  if (event.task?.phase === "succeeded") void loadProviderStates();
}

let loading: Promise<void> | null = null;
/** `GET /api/providers`. Callers that ask while it is on its way share it. */
export function loadProviderStates(): Promise<void> {
  loading ??= apiRequest<{ providers: ProviderInfo[] }>("/api/providers")
    .then(
      ({ providers }) => setProviders(providers),
      (cause) => useProviders.setState({ error: cause instanceof Error ? cause.message : t("sm.providersFailed") }),
    )
    .finally(() => {
      loading = null;
    });
  return loading;
}

// ---------- the live stream ----------

const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;

let source: EventSource | null = null;
let watchers = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let wait = RETRY_FIRST_MS;

const parse = (event: Event) => {
  try {
    return JSON.parse((event as MessageEvent).data);
  } catch {
    return null;
  }
};

function open() {
  if (source || typeof EventSource === "undefined") return;
  clearTimeout(retry);
  const stream = openEventSource("/api/providers/events");
  source = stream;
  stream.addEventListener("open", () => {
    // The gateway sends the whole list again on every connection.
    renewed = opened;
    opened = true;
    wait = RETRY_FIRST_MS;
  });
  stream.addEventListener("providers", (event) => {
    const data = parse(event);
    if (Array.isArray(data?.providers)) receive({ type: "providers", providers: data.providers });
  });
  stream.addEventListener("task", (event) => {
    const data = parse(event);
    if (typeof data?.id === "string") receive({ type: "task", id: data.id, task: data.task ?? null });
  });
  stream.addEventListener("error", () => {
    // Connecting: the browser retries by itself. Closed (a 401 or 5xx on the reconnect): it won't, so this does.
    if (stream.readyState !== 2 || source !== stream) return;
    stream.close();
    source = null;
    if (watchers === 0) return;
    retry = setTimeout(open, wait);
    wait = Math.min(wait * 2, RETRY_MAX_MS);
  });
}

/** Opens the stream for as long as something on screen needs it, and reads the list once now. Returns the way back. */
export function watchProviders(): () => void {
  watchers++;
  open();
  void loadProviderStates();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--watchers > 0) return;
    clearTimeout(retry);
    source?.close();
    source = null;
  };
}

/** Keeps the list live while the calling component is mounted. */
export function useWatchProviders() {
  useEffect(() => watchProviders(), []);
}

// ---------- doing ----------

const path = (id: string, rest: string) => `/api/providers/${encodeURIComponent(id)}/${rest}`;

function keep(id: string, task: ProviderTask | null) {
  useProviders.setState((state) => ({ list: withTask(state.list, id, task) }));
  return task;
}

/**
 * Runs a request that answers with the task and keeps that answer, unless the stream said something about the task while
 * it was out: the CLI can re-prompt (a refused code) before the reply to the code reaches the page, and the reply would
 * put the older state back over the newer one.
 */
async function act(id: string, request: () => Promise<{ task: ProviderTask | null }>) {
  const before = heard.get(id) ?? 0;
  const { task } = await request();
  return (heard.get(id) ?? 0) === before
    ? keep(id, task)
    : (useProviders.getState().list?.find((p) => p.id === id)?.task ?? null);
}

function asking(id: string, kind: "install" | "sign-in" | undefined) {
  useProviders.setState((state) => ({ asking: { ...state.asking, [id]: kind } }));
}

/** Starts (or returns) the install. A failure rejects with the gateway's sentence. */
export async function startInstall(id: string) {
  asking(id, "install");
  try {
    return await act(id, () => apiRequest<{ task: ProviderTask }>(path(id, "install"), { method: "POST" }));
  } finally {
    asking(id, undefined);
  }
}

/** Starts (or returns) the sign-in; answers once it has its link, or after the gateway's 15 s. */
export async function startSignIn(id: string, method?: "browser" | "device") {
  asking(id, "sign-in");
  try {
    return await act(id, () =>
      apiRequest<{ task: ProviderTask }>(path(id, "sign-in"), {
        method: "POST",
        ...(method ? { body: JSON.stringify({ method }) } : {}),
      }),
    );
  } finally {
    asking(id, undefined);
  }
}

/** The person's answer to a sign-in that waits: a pasted code, a form, or a yes or no. */
export async function answerSignIn(
  id: string,
  answer: { code: string } | { values: Record<string, string> } | { action: "accept" | "decline" },
) {
  return act(id, () =>
    apiRequest<{ task: ProviderTask }>(path(id, "sign-in/code"), { method: "POST", body: JSON.stringify(answer) }),
  );
}

/** Drops a finished task from this page (not from the gateway), so a new try doesn't open on the last one's ending. */
export function forgetFinished(id: string) {
  const task = useProviders.getState().list?.find((provider) => provider.id === id)?.task;
  if (task && task.phase !== "starting" && task.phase !== "waiting" && task.phase !== "running") keep(id, null);
}

/** Stops the sign-in and the process behind it. */
export async function cancelSignIn(id: string) {
  return act(id, () => apiRequest<{ task: ProviderTask | null }>(path(id, "sign-in"), { method: "DELETE" }));
}

/** Another account of a provider that is here: its id, signed out. */
export async function addAccount(driver: string, name: string): Promise<string> {
  const { id } = await apiRequest<{ id: string }>("/api/providers", {
    method: "POST",
    body: JSON.stringify({ driver, name }),
  });
  await loadProviderStates();
  return id;
}

/** Takes out an account `addAccount` made. The gateway refuses one that is signed in. */
export async function removeAccount(id: string) {
  await apiRequest(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE" });
  await loadProviderStates();
}

/** Turns on a provider that is off in T3. */
export async function turnOnProvider(id: string) {
  await apiRequest(path(id, "turn-on"), { method: "POST" });
  await loadProviderStates();
}

export async function signOutAccount(id: string) {
  await apiRequest(path(id, "sign-out"), { method: "POST" });
  forgetFinished(id);
  await loadProviderStates();
}

export function resetProvidersForTest() {
  clearTimeout(retry);
  source?.close();
  source = null;
  renewed = false;
  opened = false;
  wait = RETRY_FIRST_MS;
  watchers = 0;
  loading = null;
  changed = null;
  heard.clear();
  useProviders.setState({ list: null, error: null, asking: {} });
}
