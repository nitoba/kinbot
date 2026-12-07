// fork: the app's client for the gateway's health API (issues #69 and #70; the routes are FORK.md "Health page") and the
// store that holds its answer. One report, read while something on screen watches it: the brand's link and Needs you only
// need to know what is wrong (a quiet read once a minute while the tab is visible); the Health page asks for a fresh one.
// A row can be asked again on its own, so one slow check never makes the others wait.
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import {
  healthNeeds,
  issueCount,
  worstState,
  type HealthAction,
  type HealthCheck,
  type HealthReport,
  type HealthState,
} from "../../../../shared/fork-health.mts";
import { apiRequest } from "../api";

type Note = { kind: "done" | "error"; text: string };

type Store = {
  /** Null until the gateway has answered once. */
  report: HealthReport | null;
  /** A read of the whole report is on its way. */
  checking: boolean;
  /** Rows asked again on their own. */
  checkingRows: Record<string, true>;
  /** Rows whose button is working, by id. */
  busy: Record<string, true>;
  /** What a button said when it finished, by row id. */
  notes: Record<string, Note>;
  /** The gateway is restarting itself (a PATH fix, a memory restart): the page says so until it answers again. */
  restarting: boolean;
  error: string | null;
};

export const useHealth = create<Store>(() => ({
  report: null,
  checking: false,
  checkingRows: {},
  busy: {},
  notes: {},
  restarting: false,
  error: null,
}));

const POLL_MS = 60_000;

/** A gateway from before this feature, or a proxy's page, answers with something that is not a report. */
const readable = (report: unknown): report is HealthReport =>
  !!report && typeof report === "object" && "checks" in report && Array.isArray(report.checks);

let loading: Promise<void> | null = null;
let loadingFresh = false;

/** `GET /api/health/report`. Callers that ask while a read is on its way share it, unless they need a fresh one and it isn't. */
export function loadHealth({ fresh = false }: { fresh?: boolean } = {}): Promise<void> {
  if (loading && (loadingFresh || !fresh)) return loading;
  const read = () => {
    useHealth.setState({ checking: true });
    return apiRequest<HealthReport>(fresh ? "/api/health/report?fresh=1" : "/api/health/report").then(
      (report) =>
        readable(report)
          ? useHealth.setState({ report, error: null, checking: false })
          : useHealth.setState({ error: "Couldn't read the health report.", checking: false }),
      (cause) =>
        useHealth.setState({
          error: cause instanceof Error ? cause.message : "Couldn't read the health report.",
          checking: false,
        }),
    );
  };
  const next: Promise<void> = (loading ? loading.then(read) : read()).finally(() => {
    if (loading === next) loading = null;
  });
  loadingFresh = fresh;
  loading = next;
  return next;
}

const without = <T extends Record<string, unknown>>(record: T, id: string): T => {
  const { [id]: _gone, ...rest } = record;
  return rest as T;
};

/** Asks the gateway about one row (a provider, a size) and swaps just that row in. */
export async function recheck(id: string): Promise<void> {
  useHealth.setState((s) => ({ checkingRows: { ...s.checkingRows, [id]: true } }));
  try {
    const row = await apiRequest<HealthCheck>(`/api/health/checks/${encodeURIComponent(id)}`);
    useHealth.setState((s) =>
      s.report && row?.id === id
        ? { report: { ...s.report, checks: s.report.checks.map((old) => (old.id === id ? row : old)) } }
        : {},
    );
  } catch {
    /* the row keeps what it said; the next read tells */
  } finally {
    useHealth.setState((s) => ({ checkingRows: without(s.checkingRows, id) }));
  }
}

/** What a row's button asks the gateway to do. The page's own actions (open a place) never come here. */
export async function runHealthAction(check: HealthCheck, action: HealthAction): Promise<void> {
  const id = check.id;
  useHealth.setState((s) => ({ busy: { ...s.busy, [id]: true }, notes: without(s.notes, id) }));
  try {
    const result = await apiRequest<{ ok: boolean; message: string; restarting?: boolean }>(
      `/api/health/actions/${encodeURIComponent(action.id)}`,
      { method: "POST", body: JSON.stringify(action.param ? { param: action.param } : {}) },
    );
    // What the gateway says first is only what it is about to do ("Restarting…"): nothing says it worked until it is back.
    useHealth.setState((s) => ({ notes: { ...s.notes, [id]: { kind: "done", text: result.message } } }));
    const back = result.restarting ? await waitForRestart() : true;
    await loadHealth({ fresh: true });
    if (result.restarting) {
      const row = useHealth.getState().report?.checks.find((candidate) => candidate.id === id);
      const text = !back
        ? "Kinbot didn't come back within a minute. Check that its service is running, then check again."
        : row?.state === "ok"
          ? action.id === "fix-path"
            ? "Kinbot restarted and now sees the command."
            : "Kinbot restarted."
          : "Kinbot restarted, but this still isn't fine. Open Details to see why.";
      useHealth.setState((s) => ({
        notes: { ...s.notes, [id]: { kind: back && row?.state === "ok" ? "done" : "error", text } },
      }));
    }
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : "That didn't work.";
    useHealth.setState((s) => ({ notes: { ...s.notes, [id]: { kind: "error", text } } }));
  } finally {
    useHealth.setState((s) => ({ busy: without(s.busy, id), restarting: false }));
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let restartPauseMs = 3000;
let restartPollMs = { gap: 1000, retry: 1500 };
/** A test doesn't wait the seconds a real restart takes. */
export function setRestartPauseForTest(ms: number) {
  restartPauseMs = ms;
  restartPollMs = { gap: ms, retry: ms };
}

/** The gateway restarts a moment after it answers: wait for it to go quiet, then for it to answer again (60 s at most). */
async function waitForRestart(): Promise<boolean> {
  useHealth.setState({ restarting: true });
  // The gateway schedules the restart a couple of seconds after it answers: let it happen before asking if it is up.
  await wait(restartPauseMs);
  for (let tries = 0; tries < 40; tries += 1) {
    try {
      const response = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(2000) });
      // The gateway answered: it may still be the old one (the restart is about to start), so ask twice a second apart.
      if (response.ok) {
        await wait(restartPollMs.gap);
        const again = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(2000) });
        if (again.ok) return true;
      }
    } catch {
      /* it is down: that is the restart */
    }
    await wait(restartPollMs.retry);
  }
  return false;
}

export function dismissNote(id: string) {
  useHealth.setState((s) => ({ notes: without(s.notes, id) }));
}

let watchers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/**
 * Keeps the report current while the caller is mounted, and only while the tab is visible. `passive` is the app's own
 * watch (the brand's link, Needs you): it reads the gateway's report as it is, up to ten seconds old.
 */
export function useWatchHealth({ passive = false }: { passive?: boolean } = {}) {
  useEffect(() => {
    watchers += 1;
    void loadHealth({ fresh: !passive });
    timer ??= setInterval(() => document.visibilityState === "visible" && void loadHealth(), POLL_MS);
    const onShow = () => document.visibilityState === "visible" && void loadHealth();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      watchers -= 1;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, [passive]);
}

export type HealthIssue = { state: HealthState; count: number };
const NONE: HealthIssue = { state: "ok", count: 0 };

/** The brand's link: the worst state and how many rows aren't fine. Nothing until the first answer. */
export function useHealthIssue(): HealthIssue {
  const report = useHealth((s) => s.report);
  return useMemo(() => (report ? { state: worstState(report.checks), count: issueCount(report) } : NONE), [report]);
}

const NO_NEEDS: HealthCheck[] = [];
/** The rows past a limit (issue #70): they count toward Needs you. */
export function useHealthNeeds(): HealthCheck[] {
  const report = useHealth((s) => s.report);
  return useMemo(() => (report ? healthNeeds(report) : NO_NEEDS), [report]);
}

export function resetHealthForTest() {
  loading = null;
  loadingFresh = false;
  watchers = 0;
  if (timer) clearInterval(timer);
  timer = null;
  useHealth.setState({
    report: null,
    checking: false,
    checkingRows: {},
    busy: {},
    notes: {},
    restarting: false,
    error: null,
  });
}
