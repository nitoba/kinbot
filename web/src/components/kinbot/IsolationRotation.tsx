// the step under the isolation switch: "Replace the keys a bot could have copied". Five states (offer, running,
// done, failed, rolled back), each with its own motion; with reduced motion every one is a fade. Kinbot replaces the vault
// key and the bots' and webhook keys; T3's key and the password are said out loud, never skipped in silence.
import { AlertTriangle, Check, Copy, KeyRound, Minus, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  getRotation,
  rotationView,
  rotationWords,
  runRotation,
  RUNNING_STEPS,
  sessionLine,
  staleSentence,
  type RotationItem,
  type RotationOutcome,
  type RotationState,
  type RotationStep,
} from "../../lib/kinbot/isolationRotation";
import { toast, useApp } from "../../store";
import { Skeleton } from "./Shimmer";

/** Opens Settings › Remote access, where the Kinbot password is set. */
const changePassword = () => useApp.setState({ settingsSection: "remote-access" });
const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");

/** The mark in front of a row: a check, a dash (Kinbot can't), a cross, an undo arrow, or a pulse while it works. */
function Mark({ state }: { state: RotationStep["state"] | "offer" | "by-hand" }) {
  return (
    <span className="kin-rot-mark" data-state={state} aria-hidden="true">
      {state === "done" || state === "offer" ? (
        <Check size={12} strokeWidth={3} />
      ) : state === "failed" ? (
        <X size={12} strokeWidth={3} />
      ) : state === "rolled-back" ? (
        <Undo2 size={12} strokeWidth={3} />
      ) : state === "partial" ? (
        <AlertTriangle size={11} strokeWidth={2.6} />
      ) : state === "running" ? (
        <span className="kin-rot-pulse" />
      ) : (
        <Minus size={12} strokeWidth={3} />
      )}
    </span>
  );
}

const STATE_WORDS: Record<RotationStep["state"], string> = {
  pending: "not started",
  running: "working",
  done: "done",
  partial: "only some",
  skipped: "not replaced",
  failed: "failed",
  "rolled-back": "put back",
};

function Steps({ steps }: { steps: RotationStep[] }) {
  if (!steps.length) return null;
  return (
    <ul className="kin-rot-rows">
      {steps.map((step, index) => {
        const state = step.state;
        return (
          <li
            key={step.id}
            className="kin-rot-row"
            data-state={state}
            style={{ ["--i" as string]: index } as CSSProperties}
          >
            <Mark state={state} />
            <span className="min-w-0">
              <span className="kin-rot-label">
                {step.label}
                <span className="sr-only"> ({STATE_WORDS[state]})</span>
              </span>
              {step.detail ? <span className="kin-rot-detail">{step.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Offer({ items }: { items: RotationItem[] }) {
  return (
    <ul className="kin-rot-rows">
      {items.map((item, index) => (
        <li
          key={item.id}
          className="kin-rot-row"
          data-state={item.replace ? "offer" : "skipped"}
          style={{ ["--i" as string]: index } as CSSProperties}
        >
          <Mark state={item.replace ? "offer" : "by-hand"} />
          <span className="min-w-0">
            <span className="kin-rot-label">
              {item.label}
              <span className="sr-only">{item.replace ? " (Kinbot replaces it)" : " (you do this one)"}</span>
            </span>
            <span className="kin-rot-detail">{item.note}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The new webhook key, once. Copy swaps to "Copied" with a small pop. */
function RevealedKey({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      toast("Couldn't copy. Select the key and copy it by hand.");
    }
  };
  return (
    <div className="kin-rot-reveal" role="group" aria-label="The new webhook key">
      <p className="kin-rot-detail">
        The new webhook key. It is shown only now: put it wherever you start your routines from.
      </p>
      <div className="kin-rot-keyrow">
        <code className="kin-rot-key" tabIndex={0}>
          {value}
        </code>
        <button
          type="button"
          className="kin-acc-action kin-rot-copy"
          data-copied={copied || undefined}
          onClick={() => void copy()}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span key={copied ? "copied" : "copy"} className="kin-rot-swap">
            {copied ? "Copied" : "Copy"}
          </span>
        </button>
      </div>
    </div>
  );
}

export function IsolationRotation({ fresh = false }: { fresh?: boolean }) {
  const [state, setState] = useState<RotationState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<RotationOutcome | null>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const [recovered, setRecovered] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const bots = useApp((app) => app.bots);
  const card = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await getRotation());
      setLoadError(null);
    } catch (error) {
      setLoadError(message(error));
    }
  }, []);
  useEffect(() => {
    let live = true;
    getRotation().then(
      (next) => {
        if (!live) return;
        setState(next);
        setLoadError(null);
        // A replacement a restart finished while nobody looked: shown as done, with its new webhook key, this once.
        if (next.recovered && next.last) {
          setOutcome(next.last);
          setReveal(next.recovered.webhookToken ?? null);
          setRecovered(true);
        }
      },
      (error: unknown) => live && setLoadError(message(error)),
    );
    return () => {
      live = false;
    };
  }, []);
  // After a run, the bots still holding an old key change as they restart. No timer: the list is read again when you come back to this window.
  useEffect(() => {
    if (outcome?.result !== "done") return;
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [outcome, load]);
  useEffect(() => {
    if (fresh) card.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [fresh]);

  const start = async () => {
    setRunning(true);
    setRefused(null);
    setOutcome(null);
    setReveal(null);
    try {
      const run = await runRotation();
      setState(run);
      setOutcome(run.outcome);
      setReveal(run.reveal?.webhookToken ?? null);
    } catch (error) {
      setRefused(message(error));
      await load();
    } finally {
      setRunning(false);
    }
  };

  if (loadError)
    return (
      <p role="alert" className="kin-rot kin-rot-note text-danger-text">
        Couldn't read the state of the key replacement: {loadError}
      </p>
    );
  if (!state)
    return (
      <section className="kin-rot shimmer-container" role="status" aria-label="Loading the key replacement">
        <Skeleton width="55%" height={16} radius={6} />
        <div className="mt-3 flex flex-col gap-1.5">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} width="100%" height={34} radius={10} />
          ))}
        </div>
      </section>
    );
  if (!state.available) return null;

  const view = rotationView({ state, outcome, running });
  const words = rotationWords(view, outcome, state.last, state.blocked, recovered);
  const names = state.staleBots.map((slug) => bots[slug]?.name ?? slug);
  const password = state.items.find((item) => item.id === "password");

  return (
    <section
      ref={card}
      className="kin-rot"
      data-view={view}
      data-new={fresh && view === "offer" ? "" : undefined}
      aria-labelledby="kin-rot-title"
      aria-busy={running}
      data-kin-trusted=""
    >
      {running ? <span className="kin-rot-bar" aria-hidden="true" /> : null}
      <div className="kin-rot-head">
        <span className="kin-rot-badge" aria-hidden="true" key={view}>
          {view === "done" ? (
            <Check size={15} strokeWidth={2.6} />
          ) : view === "failed" ? (
            <X size={15} strokeWidth={2.6} />
          ) : view === "rolled-back" || view === "stuck" || view === "blocked" ? (
            <AlertTriangle size={15} />
          ) : (
            <KeyRound size={15} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="kin-rot-title" className="kin-rot-title" key={`t-${view}`}>
            {words.title}
          </h3>
          <p
            className="kin-rot-lead"
            key={`l-${view}`}
            role={view === "failed" || view === "rolled-back" || view === "stuck" ? "alert" : "status"}
          >
            {words.lead}
          </p>
        </div>
      </div>

      {view === "offer" ? (
        <Offer items={state.items} />
      ) : view === "running" ? (
        <Steps steps={RUNNING_STEPS} />
      ) : (
        <Steps steps={outcome?.steps ?? state.last?.steps ?? []} />
      )}

      {view === "blocked" && state.blocked?.kind === "sessions" ? (
        <ul className="kin-rot-rows">
          {state.blocked.bots.map((bot, index) => (
            <li
              key={bot.slug}
              className="kin-rot-row"
              data-state="partial"
              style={{ ["--i" as string]: index } as CSSProperties}
            >
              <Mark state="partial" />
              <span className="min-w-0">
                <span className="kin-rot-label">{bot.name}</span>
                <span className="kin-rot-detail">{sessionLine(bot)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {reveal && view === "done" ? <RevealedKey value={reveal} /> : null}

      {names.length && view === "done" ? (
        <p className="kin-rot-stale" role="status">
          <AlertTriangle size={13} aria-hidden="true" /> {staleSentence(names)}
        </p>
      ) : null}

      {refused ? (
        <p className="kin-rot-refused" role="alert">
          {refused}
        </p>
      ) : null}

      {view === "done" && password ? (
        <p className="kin-rot-foot">
          <strong>Your Kinbot password.</strong> {password.note}
        </p>
      ) : null}

      <div className="kin-rot-actions">
        <button
          type="button"
          className="kin-rot-go"
          disabled={running}
          onClick={() => void (view === "blocked" ? load() : start())}
          data-busy={running || undefined}
        >
          {running
            ? "Replacing…"
            : view === "offer"
              ? "Replace the keys"
              : view === "blocked"
                ? "Check again"
                : view === "done"
                  ? "Replace them again"
                  : "Try again"}
        </button>
        {!state.passwordInEnv && !running ? (
          <button type="button" className="kin-acc-action kin-rot-pw" onClick={changePassword}>
            <KeyRound size={14} aria-hidden="true" /> Change the Kinbot password
          </button>
        ) : null}
      </div>
    </section>
  );
}
