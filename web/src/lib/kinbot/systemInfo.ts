// What the gateway says about itself (`/api/system`: the version it runs, a newer one, what the last update did), read once for
// every place that shows it: the sidebar's "Restart for X", What's new's corner, the Updates badge and the update toast never
// disagree. It is read when the first of them shows, every two minutes while the tab is in view, and on coming back to it.
import { create } from "zustand";
import { api, type SystemInfo } from "../api";

type Store = {
  info: SystemInfo | null;
  /** The gateway was asked, whether or not it answered: before that nobody knows if an update waits. */
  asked: boolean;
};
export const useSystemInfo = create<Store>(() => ({ info: null, asked: false }));

let latest = 0;
/** Read it now (`check`: the gateway asks GitHub first). A newer read wins over an older one still on its way. */
export async function readSystem(check = false): Promise<SystemInfo> {
  const mine = ++latest;
  try {
    const info = await api.system(check);
    if (mine === latest) useSystemInfo.setState({ info, asked: true });
    return info;
  } catch (cause) {
    useSystemInfo.setState({ asked: true }); // Offline or rate-limited: keep what we had
    throw cause;
  }
}

/** Cheap: the gateway answers from the result of its own 15-minute check, without asking GitHub. */
const POLL_MS = 2 * 60 * 1000;
let watchers = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const poll = () => {
  if (!document.hidden) void readSystem().catch(() => {});
};

/** Keep it fresh while something shows it; returns the way out. */
export function watchSystem(): () => void {
  if (++watchers === 1) {
    poll();
    timer = setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", poll);
  }
  return () => {
    if (--watchers > 0) return;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", poll);
  };
}

/** An update started from the sidebar: what the corner and the popover say about it, whichever of them is open. */
type UpdateRun = { version: string | null; error: string };
export const useUpdateRun = create<UpdateRun>(() => ({ version: null, error: "" }));
