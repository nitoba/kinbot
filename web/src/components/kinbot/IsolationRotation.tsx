// the step under the isolation switch: "Replace the keys a bot could have copied". Five states (offer, running,
// done, failed, rolled back), each with its own motion; with reduced motion every one is a fade. Kinbot replaces the vault
// key and the bots' and webhook keys; T3's key and the password are said out loud, never skipped in silence.
import { CheckIcon, CopyIcon, KeyRoundIcon, MinusIcon, TriangleAlertIcon, Undo2Icon, XIcon } from "../../icons";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  getRotation,
  rotationView,
  rotationWords,
  runRotation,
  runningSteps,
  stepLabel,
  itemLabel,
  itemNote,
  sessionLine,
  staleSentence,
  type RotationItem,
  type RotationOutcome,
  type RotationState,
  type RotationStep,
} from "../../lib/kinbot/isolationRotation";
import { toast, useApp } from "../../store";
import { Skeleton } from "./Shimmer";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { t } from "../../lib/i18n";

/** Opens Settings › Remote access, where the Kinbot password is set. */
const changePassword = () => useApp.setState({ settingsSection: "remote-access" });
const message = (error: unknown) => (error instanceof Error ? error.message : t("words.somethingWrong"));

/** The mark in front of a row: a check, a dash (Kinbot can't), a cross, an undo arrow, or a pulse while it works. */
function Mark({ state }: { state: RotationStep["state"] | "offer" | "by-hand" }) {
  return (
    <span className="kin-rot-mark" data-state={state} aria-hidden="true">
      {state === "done" || state === "offer" ? (
        <CheckIcon size={12} />
      ) : state === "failed" ? (
        <XIcon size={12} />
      ) : state === "rolled-back" ? (
        <Undo2Icon size={12} />
      ) : state === "partial" ? (
        <TriangleAlertIcon size={11} />
      ) : state === "running" ? (
        <span className="kin-rot-pulse" />
      ) : (
        <MinusIcon size={12} />
      )}
    </span>
  );
}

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
                {stepLabel(step)}
                <span className="sr-only"> ({t(`rot.state.${state}` as MessageKey)})</span>
              </span>
              {step.detail ? <span className="kin-rot-detail">{step.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Offer({ items, passwordInEnv }: { items: RotationItem[]; passwordInEnv: boolean }) {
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
              {itemLabel(item)}
              <span className="sr-only">{item.replace ? t("rot.replacesIt") : t("rot.youDoIt")}</span>
            </span>
            <span className="kin-rot-detail">{itemNote(item, passwordInEnv)}</span>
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
      toast(t("rot.copyFailed"));
    }
  };
  return (
    <div className="kin-rot-reveal" role="group" aria-label={t("rot.newKey")}>
      <p className="kin-rot-detail">{t("rot.newKeyNote")}</p>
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
          {copied ? <CheckIcon size={14} aria-hidden="true" /> : <CopyIcon size={14} aria-hidden="true" />}
          <span key={copied ? "copied" : "copy"} className="kin-rot-swap">
            {copied ? t("words.copied") : t("rot.copy")}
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
        {t("rot.loadFailed", { error: loadError })}
      </p>
    );
  if (!state)
    return (
      <section className="kin-rot shimmer-container" role="status" aria-label={t("rot.loading")}>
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
            <CheckIcon size={15} />
          ) : view === "failed" ? (
            <XIcon size={15} />
          ) : view === "rolled-back" || view === "stuck" || view === "blocked" ? (
            <TriangleAlertIcon size={15} />
          ) : (
            <KeyRoundIcon size={15} />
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
        <Offer items={state.items} passwordInEnv={state.passwordInEnv} />
      ) : view === "running" ? (
        <Steps steps={runningSteps()} />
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
          <TriangleAlertIcon size={13} aria-hidden="true" /> {staleSentence(names)}
        </p>
      ) : null}

      {refused ? (
        <p className="kin-rot-refused" role="alert">
          {refused}
        </p>
      ) : null}

      {view === "done" && password ? (
        <p className="kin-rot-foot">
          <strong>{t("rot.passwordStrong")}</strong> {itemNote(password, state.passwordInEnv)}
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
            ? t("rot.btn.replacing")
            : view === "offer"
              ? t("rot.btn.replace")
              : view === "blocked"
                ? t("rot.btn.check")
                : view === "done"
                  ? t("rot.btn.again")
                  : t("account.retry")}
        </button>
        {!state.passwordInEnv && !running ? (
          <button type="button" className="kin-acc-action kin-rot-pw" onClick={changePassword}>
            <KeyRoundIcon size={14} aria-hidden="true" /> {t("rot.btn.password")}
          </button>
        ) : null}
      </div>
    </section>
  );
}
