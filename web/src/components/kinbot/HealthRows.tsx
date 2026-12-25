// The pieces of the Health page that only draw (issues #69 and #70): a row (state, one plain sentence, one action),
// its meter, its details, and the one button, which opens a place in the app, starts a sign-in, or asks the gateway to
// do something after a confirmation. Used by the page and by the Needs you cards, so a row means the same in both.
import { clsx } from "clsx";
import { CheckIcon, ChevronDownIcon, CircleDashedIcon, TriangleAlertIcon, XIcon } from "../../icons";
import { useLayoutEffect, useRef, useState } from "react";
import { formatBytes, type HealthAction, type HealthCheck, type HealthState } from "../../../../shared/health.mts";
import { dismissNote, recheck, runHealthAction, useHealth } from "../../lib/kinbot/health";
import { openRoutines, openSettings } from "../../store";
import { focusKeepAwake } from "../../lib/kinbot/routineChecks";
import { Modal, Pill } from "../ui";
import { Slot, Tile } from "./finish";
import { ModalFooter } from "./ModalFooter";
import { Skeleton } from "./Shimmer";
import { ProviderFlowDialog } from "./ProviderFlow";
import { getLocale, t } from "../../lib/i18n";

const TINT: Record<HealthState, "success" | "warn" | "danger" | undefined> = {
  ok: "success",
  optional: undefined,
  warn: "warn",
  problem: "danger",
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
export function StateMark({ state, size = 38 }: { state: HealthState | "checking"; size?: number }) {
  // Waiting is the design system's shimmer, in the mark's own shape, never a spinner.
  if (state === "checking")
    return (
      <span
        key={state}
        role="img"
        aria-label={STATE_WORD.checking}
        data-state="checking"
        style={{ width: size, height: size }}
        className="shimmer-container shrink-0 overflow-hidden rounded-[11px]"
      >
        <Skeleton width="100%" height={size} radius={11} />
      </span>
    );
  const Icon =
    state === "ok" ? CheckIcon : state === "optional" ? CircleDashedIcon : state === "warn" ? TriangleAlertIcon : XIcon;
  return (
    <span key={state} role="img" aria-label={STATE_WORD[state]} data-state={state} className="kin-count shrink-0">
      <Tile size={size} tint={TINT[state]}>
        <Icon size={Math.round(size * 0.48)} />
      </Tile>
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
        data-tone={check.state === "ok" ? "success" : check.state === "warn" ? "warn" : "danger"}
        className="kf-meter kin-health-meter relative min-w-0 flex-1"
      >
        <span style={{ ["--value" as string]: Math.max(2, Math.round(share * 100)) }} />
        <i
          aria-hidden="true"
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
    <Modal onClose={onClose} title={`${action.label}?`} className="w-[440px] max-w-full">
      <div className="flex flex-col gap-2 px-5 pb-5">
        <p className="text-[14px] leading-[21px]">{action.confirm}</p>
        <p className="text-[12.5px] text-muted [overflow-wrap:anywhere]">{check.title}</p>
        <Place check={check} />
      </div>
      <ModalFooter>
        <Pill variant="ghost" onClick={onClose}>
          {t("words.cancel")}
        </Pill>
        <Pill onClick={onGo}>{action.label}</Pill>
      </ModalFooter>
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
    if (action.id === "open-keep-awake") {
      focusKeepAwake();
      return openRoutines();
    }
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

/** The folder a row is about: somebody else's words, so apart from its sentence, and never read right to left. */
export function Place({ check }: { check: HealthCheck }) {
  if (!check.place) return null;
  return (
    <p
      dir="ltr"
      data-place=""
      className="mt-1.5 font-mono text-[12px] leading-[18px] text-muted [overflow-wrap:anywhere] [unicode-bidi:isolate]"
    >
      {check.place}
    </p>
  );
}

/** Files and what was found in each. A list with more than fits says so: an edge that fades between two lines shows nothing. */
function Files({ files }: { files: NonNullable<HealthCheck["files"]> }) {
  const list = useRef<HTMLUListElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const measure = () => setScrolls(box.scrollHeight > box.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }); // after every drawing: a list that is full doesn't change its size with what is in it
  return (
    <div>
      <ul
        ref={list}
        dir="ltr"
        tabIndex={scrolls ? 0 : undefined}
        className="scroll-thin kf-fade flex max-h-[420px] flex-col gap-2 overflow-y-auto font-mono text-[12px] leading-[18px] [unicode-bidi:isolate]"
      >
        {files.map(({ file, says }, index) => (
          <li key={index} className="[overflow-wrap:anywhere]">
            <span className="font-medium">{file}</span>
            {says.map((said, line) => (
              <span key={line} className="block pl-3 text-muted">
                {said}
              </span>
            ))}
          </li>
        ))}
      </ul>
      {scrolls && (
        <p data-scrolls="" className="mt-1.5 border-t border-line pt-1.5 text-[12px] leading-[18px] text-muted">
          {t("repos.scroll")}
        </p>
      )}
    </div>
  );
}

/** The technical part and the steps of a guide, under the row. */
export function Details({ check, open }: { check: HealthCheck; open: boolean }) {
  if (!check.detail && !check.guide?.length && !check.files?.length) return null;
  return (
    <Slot open={open} className="kin-health-more">
      <div className="kf-inset mt-2 flex flex-col gap-2 text-[12.5px] leading-[19px]">
        {check.files && <Files files={check.files} />}
        {check.guide && (
          <ol className="list-decimal pl-4 text-muted">
            {check.guide.map((step, index) => (
              <li key={index} className="py-0.5 [overflow-wrap:anywhere]">
                {step}
              </li>
            ))}
          </ol>
        )}
        {check.detail && (
          <pre className="font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-muted">
            {check.detail}
          </pre>
        )}
        {check.also && (
          <div className="flex justify-end">
            <HealthButton check={check} action={check.also} variant="soft" />
          </div>
        )}
      </div>
    </Slot>
  );
}

/** One row of the page. `main`: its button is the page's main one. */
export function HealthRow({ check, main }: { check: HealthCheck; main?: boolean }) {
  const asking = useHealth((s) => !!s.checkingRows[check.id]);
  const [open, setOpen] = useState(false);
  const shown = asking ? "checking" : check.state;
  const hasMore = !!check.detail || !!check.guide?.length || !!check.files?.length;
  const guideAction = check.action?.id === "guide";
  return (
    <div data-check={check.id} data-state={shown} className="kf-row kin-health-row">
      <div className="kf-row-main items-start">
        <StateMark state={shown} />
        <div className="kf-row-copy">
          <div className="kf-row-title">{check.title}</div>
          <p className="kf-row-detail">{check.message}</p>
          <Place check={check} />
          <Meter check={check} />
          <RowNote id={check.id} />
          {hasMore && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className="kin-health-toggle"
            >
              {t("words.details")}
              <ChevronDownIcon size={13} aria-hidden="true" data-open={open || undefined} />
            </button>
          )}
          <Details check={check} open={open} />
        </div>
      </div>
      {check.action && (
        <div className="kf-row-end">
          <HealthButton
            check={check}
            action={check.action}
            variant={main ? "primary" : "soft"}
            onGuide={guideAction ? () => setOpen((value) => !value) : undefined}
          />
        </div>
      )}
    </div>
  );
}
