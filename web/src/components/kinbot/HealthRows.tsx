// The pieces of the Health page that only draw (issues #69 and #70): a row (state, one plain sentence, one action),
// its meter, its details, and the one button, which opens a place in the app, starts a sign-in, or asks the gateway to
// do something after a confirmation. Used by the page and by the Needs you cards, so a row means the same in both.
import { clsx } from "clsx";
import { CheckIcon, ChevronDownIcon, CircleDashedIcon, TriangleAlertIcon, XIcon } from "../../icons";
import { useState } from "react";
import { formatBytes, type HealthAction, type HealthCheck, type HealthState } from "../../../../shared/health.mts";
import { dismissNote, recheck, runHealthAction, useHealth } from "../../lib/kinbot/health";
import { openSettings } from "../../store";
import { Modal, Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { ProviderFlowDialog } from "./ProviderFlow";
import { getLocale, t } from "../../lib/i18n";

const TONE: Record<HealthState | "checking", string> = {
  ok: "bg-success-bg text-success-text",
  optional: "bg-fill-2 text-text-subtle",
  warn: "bg-warn-bg text-warn-text",
  problem: "bg-danger-bg text-danger-text",
  checking: "bg-fill-2 text-text-subtle",
};

const STATE_WORD: Record<HealthState | "checking", string> = {
  get ok() {
    return t("healthRows.allGood");
  },
  get optional() {
    return t("healthRows.optional");
  },
  get warn() {
    return t("healthRows.worthLook");
  },
  get problem() {
    return t("healthRows.needsFixing");
  },
  get checking() {
    return t("words.checking");
  },
};

/** The round state mark at a row's left. It pops when the state changes, and spins while the row is being asked again. */
export function StateMark({ state, size = 36 }: { state: HealthState | "checking"; size?: number }) {
  // Waiting is the design system's shimmer, in the mark's own shape, never a spinner.
  if (state === "checking")
    return (
      <span
        key={state}
        role="img"
        aria-label={STATE_WORD.checking}
        data-state="checking"
        style={{ width: size, height: size }}
        className="shrink-0 overflow-hidden rounded-xl"
      >
        <Skeleton width="100%" height={size} radius={12} />
      </span>
    );
  const Icon =
    state === "ok" ? CheckIcon : state === "optional" ? CircleDashedIcon : state === "warn" ? TriangleAlertIcon : XIcon;
  return (
    <span
      key={state}
      role="img"
      aria-label={STATE_WORD[state]}
      data-state={state}
      style={{ width: size, height: size }}
      className={clsx("kin-count kin-health-mark grid shrink-0 place-items-center rounded-xl", TONE[state])}
    >
      <Icon size={Math.round(size * 0.46)} aria-hidden="true" />
    </span>
  );
}

/** A size against its two limits: the bar fills to the red limit, and its colour is the row's state. */
export function Meter({ check }: { check: HealthCheck }) {
  const { meter } = check;
  if (!meter) return null;
  const share = meter.problem > 0 ? Math.max(0, Math.min(1, meter.value / meter.problem)) : 0;
  const words = meter.text ?? formatBytes(meter.value, getLocale());
  return (
    <div className="mt-2 flex items-center gap-2.5" data-meter>
      <div
        role="meter"
        aria-label={`${check.title}: ${words}`}
        aria-valuemin={0}
        aria-valuemax={meter.problem}
        aria-valuenow={Math.min(meter.value, meter.problem)}
        aria-valuetext={words}
        className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-fill-2"
      >
        <span
          className={clsx(
            "kin-health-fill absolute inset-y-0 left-0 rounded-full",
            check.state === "ok" ? "bg-success" : check.state === "warn" ? "bg-warn" : "bg-danger",
          )}
          style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
        />
        <span
          aria-hidden="true"
          className="absolute inset-y-0 w-px bg-line-strong"
          style={{
            left: `${meter.problem > 0 ? Math.max(0, Math.min(100, Math.round((meter.warn / meter.problem) * 100))) : 0}%`,
          }}
        />
      </div>
      <span className="tabular w-[72px] shrink-0 text-right text-[12px] font-medium">{words}</span>
    </div>
  );
}

function Confirm({
  check,
  action,
  onClose,
  onGo,
}: {
  check: HealthCheck;
  action: HealthAction;
  onClose: () => void;
  onGo: () => void;
}) {
  return (
    <Modal onClose={onClose} label={action.label} className="w-[420px] max-w-full">
      <div className="flex flex-col gap-3 px-[22px] pt-[22px] pb-[18px]">
        <h2 className="font-display text-[17px] leading-6 font-semibold">{action.label}?</h2>
        <p className="text-[13.5px] leading-5 text-muted">{action.confirm}</p>
        <p className="text-[12.5px] text-text-subtle">{check.title}</p>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-[22px] py-3">
        <Pill variant="ghost" onClick={onClose}>
          {t("words.cancel")}
        </Pill>
        <Pill onClick={onGo}>{action.label}</Pill>
      </div>
    </Modal>
  );
}

/**
 * A row's one button. `onGuide` opens the row's steps (the page shows them under the row; Needs you opens the page).
 * Sign in and Install open the providers' own dialog, the one Settings uses.
 */
export function HealthButton({
  check,
  action,
  onGuide,
  variant,
  className,
}: {
  check: HealthCheck;
  action: HealthAction;
  onGuide?: () => void;
  variant?: "primary" | "soft";
  /** Added to the button: a rich card's footer gives it the card's own look. */
  className?: string;
}) {
  const busy = useHealth((s) => !!s.busy[check.id]);
  const [flow, setFlow] = useState<"sign-in" | "install" | null>(null);
  const [asking, setAsking] = useState(false);
  const go = () => {
    setAsking(false);
    void runHealthAction(check, action);
  };
  const press = () => {
    if (action.id === "guide") return onGuide?.();
    if (action.id === "recheck") return void recheck(check.id);
    if (action.id === "open-providers") return openSettings("models");
    if (action.id === "open-notifications") return openSettings("notifications");
    if (action.id === "open-remote") return openSettings("remote-access");
    if (action.id === "sign-in" || action.id === "install") return setFlow(action.id);
    if (action.confirm) return setAsking(true);
    go();
  };
  return (
    <>
      <Pill
        variant={variant ?? (check.state === "problem" ? "primary" : "soft")}
        loading={busy}
        onClick={press}
        data-health-action={action.id}
        className={clsx("max-md:h-11 max-md:px-4", className)}
      >
        {busy && action.id !== "guide" ? workingLabel(action) : action.label}
      </Pill>
      {flow && action.param && (
        <ProviderFlowDialog
          providerId={action.param}
          kind={flow}
          onClose={() => {
            setFlow(null);
            void recheck(check.id);
          }}
        />
      )}
      {asking && <Confirm check={check} action={action} onClose={() => setAsking(false)} onGo={go} />}
    </>
  );
}

const WORKING: Partial<Record<HealthAction["id"], string>> = {
  get "fix-path"() {
    return t("words.adding");
  },
  get "checkpoint-kinbot"() {
    return t("healthRows.shrinking");
  },
  get "backup-kinbot"() {
    return t("words.copying");
  },
  get "trim-kinbot"() {
    return t("healthRows.cleaning");
  },
  get "restart-service"() {
    return t("words.restarting");
  },
};
const workingLabel = (action: HealthAction) => WORKING[action.id] ?? t("words.working");

/** What the last action said under its row: the result in plain words, or why it didn't work. */
export function RowNote({ id }: { id: string }) {
  const note = useHealth((s) => s.notes[id]);
  if (!note) return null;
  return (
    <p
      role={note.kind === "error" ? "alert" : "status"}
      className={clsx(
        "kin-swap mt-1.5 flex items-start gap-1.5 text-[12.5px] leading-[18px]",
        note.kind === "error" ? "text-danger-text" : "text-success-text",
      )}
    >
      <span className="min-w-0 flex-1">{note.text}</span>
      <button
        type="button"
        aria-label={t("common.dismiss")}
        onClick={() => dismissNote(id)}
        className="grid size-5 shrink-0 place-items-center rounded-full text-text-subtle hover:bg-hover"
      >
        <XIcon size={12} aria-hidden="true" />
      </button>
    </p>
  );
}

/** The technical part and the steps of a guide, under the row. */
export function Details({ check, open }: { check: HealthCheck; open: boolean }) {
  if (!open || (!check.detail && !check.guide?.length)) return null;
  return (
    <div className="kin-swap mt-2 flex flex-col gap-2 rounded-lg bg-fill-1 px-3 py-2.5 text-[12.5px] leading-[18px]">
      {check.guide && (
        <ol className="list-decimal pl-4 text-muted">
          {check.guide.map((step) => (
            <li key={step} className="py-0.5">
              {step}
            </li>
          ))}
        </ol>
      )}
      {check.detail && (
        <pre className="font-mono text-[11.5px] leading-[17px] break-words whitespace-pre-wrap text-text-subtle">
          {check.detail}
        </pre>
      )}
    </div>
  );
}

/** One row of the page. */
export function HealthRow({ check }: { check: HealthCheck }) {
  const asking = useHealth((s) => !!s.checkingRows[check.id]);
  const [open, setOpen] = useState(false);
  const shown = asking ? "checking" : check.state;
  const hasMore = !!check.detail || !!check.guide?.length;
  const guideAction = check.action?.id === "guide";
  return (
    <div
      data-check={check.id}
      data-state={shown}
      className="kin-health-row flex flex-wrap items-start gap-x-3.5 gap-y-2 border-b border-line px-4 py-3.5 last:border-b-0"
    >
      <StateMark state={shown} />
      <div className="min-w-0 flex-1 basis-[220px]">
        <div className="text-[13.5px] font-medium">{check.title}</div>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-text-subtle">{check.message}</p>
        <Meter check={check} />
        <RowNote id={check.id} />
        {hasMore && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="mt-1.5 inline-flex items-center gap-1 rounded text-[12px] text-text-subtle hover:text-fg"
          >
            {t("words.details")}
            <ChevronDownIcon
              size={12}
              aria-hidden="true"
              className={clsx("kin-health-chevron", open && "rotate-180")}
            />
          </button>
        )}
        <Details check={check} open={open} />
      </div>
      {check.action && (
        <div className="flex shrink-0 items-center self-center max-md:ml-[50px] max-md:self-start">
          <HealthButton
            check={check}
            action={check.action}
            onGuide={guideAction ? () => setOpen((value) => !value) : undefined}
          />
        </div>
      )}
    </div>
  );
}
