// The app's client for a bot's pause (server/bot-pause-routes.mts) and the store that holds what the gateway says. The gateway tells
// when it changes (`bot-pauses`); every action answers with the bot's own view, so what the person did is on screen at once.
import { create } from "zustand";
import type { BotPauses, BotPauseView, PauseNotice, PauseRunning } from "../../../../shared/bot-pause.mts";
import { apiRequest } from "../api";
import { inPersonMode } from "./people/mode.ts";

type Store = {
  bots: Record<string, BotPauseView>;
  /** Until when, for every bot that is paused: all a person is told. */
  notices: Record<string, { until: string | null }>;
};
export const usePauses = create<Store>(() => ({ bots: {}, notices: {} }));

const noticesOf = (list: readonly (PauseNotice & { phase?: string })[]) =>
  Object.fromEntries(list.filter((one) => one.phase !== "back").map(({ slug, until }) => [slug, { until }]));

let asked = 0;
export async function loadPauses(): Promise<void> {
  const mine = ++asked;
  const answer = await apiRequest<Partial<BotPauses> & { notices?: PauseNotice[] }>("/api/bot-pauses").catch(
    () => null,
  );
  if (!answer || mine !== asked) return; // no answer, or an older one: what is on screen stays
  const bots = Array.isArray(answer.bots) ? answer.bots : [];
  usePauses.setState({
    bots: Object.fromEntries(bots.map((one) => [one.slug, one])),
    notices: noticesOf(answer.notices ?? bots),
  });
}
export const receivePauses = () => void loadPauses();

let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;
/** A person's page hears only of its rooms, so while a bot's face or a message that waits is on screen it asks now and then. */
export function watchPauses(): () => void {
  if (!inPersonMode()) return () => {};
  if (watchers++ === 0) {
    void loadPauses();
    timer = setInterval(() => document.visibilityState !== "hidden" && void loadPauses(), 60_000);
  }
  return () => {
    if (--watchers === 0) clearInterval(timer);
  };
}

function take(slug: string, view: BotPauseView | null) {
  asked += 1; // a list that was on its way is older than this
  usePauses.setState((state) => {
    const { [slug]: _old, ...rest } = state.bots;
    const bots = view ? { ...rest, [slug]: view } : rest;
    return { bots, notices: noticesOf(Object.values(bots)) };
  });
}
async function act(slug: string, method: string, path = "", body?: object) {
  const { pause } = await apiRequest<{ pause: BotPauseView | null }>(`/api/bots/${slug}/pause${path}`, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (inPersonMode()) return void loadPauses();
  take(slug, pause);
}
const at = (list: "kept" | "missed", id: string) => `/${list}/${encodeURIComponent(id)}`;

export const pauseBot = (slug: string, until: string | null, running: PauseRunning) =>
  act(slug, "POST", "", { until, running });
export const resumeBot = (slug: string) => act(slug, "DELETE");
export const retryPause = (slug: string) => act(slug, "POST", "/retry");
export const doAllLeft = (slug: string) => act(slug, "POST", "/all");
export const leaveAll = (slug: string) => act(slug, "POST", "/leave");
export const answerKept = (slug: string, id: string) => act(slug, "POST", at("kept", id));
export const removeKept = (slug: string, id: string) => act(slug, "DELETE", at("kept", id));
export const runMissed = (slug: string, taskId: string) => act(slug, "POST", at("missed", taskId));
