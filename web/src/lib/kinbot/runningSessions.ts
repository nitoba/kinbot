// (#160) The bot sessions running with another isolation setup than the one now (server/bot-sessions.mts): the calls, and the hook the
// Permissions page and a bot's Access tab read them with.
import { useCallback, useEffect, useState } from "react";
import type { RestartOutcome, RunningSession, SessionsAnswer } from "../../../../shared/bot-sessions.mts";
import { apiRequest } from "../api";

export type { RestartOutcome, RunningSession, SessionsAnswer };

export const getRunningSessions = () => apiRequest<SessionsAnswer>("/api/isolation/sessions", { cache: "no-store" });

export const restartSessions = (threads: { id: string; stop?: true }[]) =>
  apiRequest<SessionsAnswer & { results: Record<string, RestartOutcome> }>("/api/isolation/sessions/restart", {
    method: "POST",
    body: JSON.stringify({ threads }),
  });

export const SESSIONS_POLL_MS = 15_000;

/** A session with an id can be restarted, unless it would come back the same. */
export const canRestart = (session: RunningSession): session is RunningSession & { threadId: string } =>
  session.threadId !== null && session.reason !== "never";

/** Whether a session runs with less than isolation gives now. */
export const exposed = (session: RunningSession) =>
  !["no-containers", "still-isolated", "read-only"].includes(session.reason);

/** Asked again while it is on screen; `null` before the first answer, and once `about` (what a session should have now) changes. */
export function useRunningSessions(about: string, skip = false) {
  const [read, setRead] = useState<{ about: string; answer: SessionsAnswer } | null>(null);
  const setAnswer = useCallback((answer: SessionsAnswer) => setRead({ about, answer }), [about]);
  useEffect(() => {
    if (skip) return;
    let live = true;
    const load = () =>
      void getRunningSessions().then(
        (next) => live && setAnswer(next),
        () => live && setAnswer({ checked: false, sessions: [] }),
      );
    load();
    const poll = window.setInterval(() => document.visibilityState !== "hidden" && load(), SESSIONS_POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      window.clearInterval(poll);
      window.removeEventListener("focus", load);
    };
  }, [setAnswer, skip]);
  return { answer: read?.about === about ? read.answer : null, setAnswer };
}
