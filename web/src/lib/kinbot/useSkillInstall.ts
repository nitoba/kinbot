// (#120) An add (or an update) from the app's side: start the gateway's job, read it every 300 ms until it ends, and
// say what happened. Cancelling asks the gateway to stop; a job that ends cancelled, failed or done is the final word.
import { useCallback, useEffect, useRef, useState } from "react";
import { cancelJob, getJob, startInstall, StoreError, type Confirmation, type Job } from "./skillsStore";
import { t } from "../i18n.ts";

export const POLL_MS = 300;

export type Install = {
  job: Job | null;
  /** `idle` before it starts, `starting` while the gateway answers, `running`, then `ended`. */
  phase: "idle" | "starting" | "running" | "ended";
  /** The gateway wants a yes first (a Codex bot, a risky audit): the reasons. */
  confirm: Confirmation[] | null;
  /** The request itself failed (nothing started): words for the person. */
  problem: string | null;
  start: (input: { repo: string; skill: string; sha: string; bots: string[]; confirm?: boolean }) => void;
  cancel: () => void;
};

export function useSkillInstall(onEnded?: (job: Job) => void): Install {
  const [job, setJob] = useState<Job | null>(null);
  const [phase, setPhase] = useState<Install["phase"]>("idle");
  const [confirm, setConfirm] = useState<Confirmation[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  const ended = useRef(onEnded);
  useEffect(() => {
    ended.current = onEnded;
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  const poll = useCallback(function poll(id: string) {
    getJob(id).then(
      (next) => {
        if (!live.current) return;
        setJob(next);
        if (next.status === "running") timer.current = window.setTimeout(() => poll(id), POLL_MS);
        else {
          setPhase("ended");
          ended.current?.(next);
        }
      },
      () => {
        // The gateway didn't answer once; the job is still its own, so ask again.
        if (live.current) timer.current = window.setTimeout(() => poll(id), POLL_MS * 4);
      },
    );
  }, []);

  const start = useCallback<Install["start"]>(
    (input) => {
      setPhase("starting");
      setProblem(null);
      setConfirm(null);
      startInstall(input).then(
        (started) => {
          if (!live.current) return;
          setJob(started);
          setPhase("running");
          poll(started.id);
        },
        (error: unknown) => {
          if (!live.current) return;
          setPhase("idle");
          if (error instanceof StoreError && error.code === "confirm") setConfirm(error.reasons);
          else setProblem(error instanceof Error ? error.message : t("sm.startFailed"));
        },
      );
    },
    [poll],
  );

  const cancel = useCallback(() => {
    if (job && job.status === "running") void cancelJob(job.id).catch(() => {});
  }, [job]);

  return { job, phase, confirm, problem, start, cancel };
}
