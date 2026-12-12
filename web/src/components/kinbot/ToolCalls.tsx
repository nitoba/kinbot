// The work log's rows (issue #117, `Guide · Tool call` and `12 · Tool calls`). One row per call: the whole row is the
// button that opens it (30 px on a desktop, 44 px on a phone, `aria-expanded`), with a kind icon, the verb in plain words,
// the target in a chip, the time or +N −M on the right and a chevron. Present tense with a shimmer while it runs, past
// tense when it is done; a call that fails shows its first error line while closed; one that waits on you is amber and
// opens itself. Consecutive calls of one kind are one row that holds them. The data is lib/kinbot/workLog.ts's.
import { clsx } from "clsx";
import {
  CheckIcon,
  ChevronRightIcon,
  DatabaseIcon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  HandIcon,
  PanelsTopLeftIcon,
  SearchIcon,
  SquareIcon,
  SquarePenIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
} from "../../icons";
import { createContext, createElement, useContext, useId, useState, type CSSProperties, type ReactNode } from "react";
import { usePhone } from "../../lib/kinbot/usePhone";
import { usePresence } from "../../lib/kinbot/presence";
import { useNow } from "../../lib/kinbot/useNow";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import { approvalAnchor, callTime, wordsFor, type StepState } from "../../lib/kinbot/toolCall";
import { groupCalls, summarize } from "../../lib/kinbot/toolGroups";
import { elapsed, type StepKind, type WorkStep } from "../../lib/kinbot/workLog";
import { CallBody, hasBody } from "./ToolBodies";
import { ShimmerText } from "./Shimmer";
import { MaskedText } from "./SecretMark";
import { AppQuotaNote, isAppQuota } from "./PlainAlerts";
import { fmt, t } from "../../lib/i18n";

const ICON: Record<StepKind, typeof TerminalIcon> = {
  command: TerminalIcon,
  edit: SquarePenIcon,
  read: FileTextIcon,
  search: SearchIcon,
  web: GlobeIcon,
  fetch: GlobeIcon,
  tool: WrenchIcon,
  app: PanelsTopLeftIcon,
  agent: GitBranchIcon,
};

/** The ids of the approval cards on screen, from the conversation (WorkLogProvider): a call waiting on one of them stays closed. */
export const ApprovalCards = createContext<ReadonlySet<string>>(new Set());

const DATABASE = /postgres|mysql|sqlite|sql|database|\bdb\b|mongo|redis/i;
const MARKS = {
  failed: XIcon,
  waiting: HandIcon,
  stopped: SquareIcon,
  check: CheckIcon,
  database: DatabaseIcon,
  ...ICON,
};

/** Which icon a call wears: the state's when it failed, waits or was stopped, else its kind's (a database's for a database tool). */
function iconKey(step: WorkStep, state: StepState, nested: boolean): keyof typeof MARKS {
  if (state === "failed" || state === "waiting" || state === "stopped") return state;
  if (nested && state === "done") return "check";
  return step.kind === "tool" && DATABASE.test(step.words.done) ? "database" : step.kind;
}

/** The node: the call's kind in a small circle; a call that failed, waits or was stopped shows that instead. */
function Node({ step, state, nested }: { step: WorkStep; state: StepState; nested: boolean }) {
  const icon = createElement(MARKS[iconKey(step, state, nested)], { size: 13, "aria-hidden": true });
  return (
    <span className="kin-step-node relative z-[1] grid size-5 shrink-0 place-items-center rounded-full bg-fill-1 text-muted">
      {icon}
    </span>
  );
}

const signed = (count: number) => fmt.number(count);

/** The right side of a row: +N −M for an edit, how long it took, `exit 1` for a command that failed, "waits for you". */
function Meta({
  step,
  state,
  open,
  now,
  seeBelow,
}: {
  step: WorkStep;
  state: StepState;
  open: boolean;
  now: number;
  seeBelow: boolean;
}) {
  if (state === "waiting") {
    return (
      <span className={clsx("kin-call-meta text-warn-text", seeBelow && "kin-call-meta-see")}>{t("calls.waits")}</span>
    );
  }
  if (state === "stopped") return <span className="kin-call-meta">{t("calls.stopped")}</span>;
  if (state === "failed") {
    const text = step.exitCode !== null && step.exitCode !== 0 ? t("calls.exit", { code: step.exitCode }) : "failed";
    return <span className="kin-call-meta text-danger-text">{text}</span>;
  }
  if (state === "running") {
    return (
      <span className="kin-call-meta">
        {step.startMs !== null ? callTime(Math.max(0, now - step.startMs), elapsed) : ""}
      </span>
    );
  }
  if (step.changes && (step.changes.added || step.changes.removed)) {
    return (
      <span className="kin-call-meta">
        {step.changes.added > 0 && <span className="text-success-text">+{signed(step.changes.added)}</span>}
        {step.changes.added > 0 && step.changes.removed > 0 && " "}
        {step.changes.removed > 0 && <span className="text-danger-text">−{signed(step.changes.removed)}</span>}
      </span>
    );
  }
  const time = step.ms !== null ? callTime(step.ms, elapsed) : "";
  const exit = open && step.exitCode !== null ? t("calls.exit", { code: step.exitCode }) : "";
  const found = !open && step.found ? step.found : "";
  return <span className="kin-call-meta">{[found || time, exit].filter(Boolean).join(" · ")}</span>;
}

/** What the row says: its label in the state's tense (shimmering while it runs) and the chips. */
function Label({ step, state }: { step: WorkStep; state: StepState }) {
  const label = wordsFor(step.words, state);
  return (
    <span
      key={state === "running" ? "live" : "settled"}
      className={clsx(
        "kin-call-label kin-swap min-w-0 truncate",
        state === "running" ? "text-fg" : state === "waiting" ? "text-fg" : "text-muted",
      )}
    >
      {state === "running" ? <ShimmerText>{label}</ShimmerText> : label}
    </span>
  );
}

function Chips({ chip, more }: { chip: string | null; more: number }) {
  if (!chip && !more) return null;
  return (
    <span className="kin-call-chips">
      {chip && (
        <code className="kin-step-chip min-w-0 shrink truncate rounded-md bg-fill-1 px-1.5 py-0.5 font-mono text-[12px] text-fg">
          <MaskedText text={chip} interactive={false} />
          {/* (#67) Inside a button there is no Show, only the dots */}
        </code>
      )}
      {more > 0 && (
        <code className="kin-step-chip shrink-0 rounded-md bg-fill-1 px-1.5 py-0.5 font-mono text-[12px] text-muted">
          +{more}
        </code>
      )}
    </span>
  );
}

type RowProps = {
  state: StepState;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  controls: string;
  children: ReactNode;
};

/** The row itself: a button that opens the call, or a plain row when there is nothing to open. */
function Row({ state, expandable, open, onToggle, controls, children }: RowProps) {
  const className = clsx("kin-call-row", expandable && "kin-call-button");
  if (!expandable) return <div className={className}>{children}</div>;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      data-state={state}
      onClick={onToggle}
      className={className}
    >
      {children}
      <ChevronRightIcon size={14} aria-hidden="true" className="kin-call-caret" />
    </button>
  );
}

/** Scrolls to the approval's card and pulses it once, so the eye finds what the call is waiting on. */
function seeApproval(approvalId: string) {
  const card = document.getElementById(approvalAnchor(approvalId));
  if (!card) return;
  card.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
  card.setAttribute("data-pulse", "");
  window.setTimeout(() => card.removeAttribute("data-pulse"), 900);
}

/** A call, or a group of calls of one kind. It keeps what the person chose across renders (an untouched group goes by its state). */
function Call({ steps, index, nested = false }: { steps: readonly WorkStep[]; index: number; nested?: boolean }) {
  const group = steps.length > 1;
  const first = steps[0]!;
  const sum = group ? summarize(steps, elapsed) : null;
  const state = sum?.state ?? first.state;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const running = state === "running";
  const now = useNow(running);
  // A call waiting on an approval whose card is in the transcript sends the eye there ("See below") instead of opening. Untouched,
  // a call that waits opens itself only when its card is nowhere in the transcript; a group stays open while it runs and when one
  // of its calls failed.
  const cards = useContext(ApprovalCards);
  const approvalId = group ? null : first.approvalId;
  const seeBelow = state === "waiting" && !!approvalId && cards.has(approvalId);
  const auto = group ? !!sum && (sum.running > 0 || sum.failed > 0) : state === "waiting" && !seeBelow;
  const expandable = group || hasBody(first);
  const open = expandable && (chosen ?? auto);
  const body = usePresence(open, 140);
  const id = useId();
  // The node pops once when a call settles (it was running and is done now).
  const [was, setWas] = useState(state);
  const [settled, setSettled] = useState(false);
  if (was !== state) {
    setWas(state);
    setSettled(was === "running" && state === "done");
  }
  const error = !open && !group && state === "failed" ? first.error : null;
  return (
    <li
      data-state={state}
      data-kind={first.kind}
      data-group={group ? "" : undefined}
      data-nested={nested ? "" : undefined}
      data-settled={settled ? "" : undefined}
      data-see={seeBelow ? "" : undefined}
      style={{ ["--kin-step-i" as string]: Math.min(index, 6) } as CSSProperties}
      className="kin-step kin-call text-[13px]"
    >
      <Row state={state} expandable={expandable} open={open} onToggle={() => setChosen(!open)} controls={id}>
        <Node step={first} state={state} nested={nested} />
        {group && sum ? <GroupLabel label={sum.label} state={state} /> : <Label step={first} state={state} />}
        <Chips chip={sum ? sum.chip : first.chip} more={sum?.more ?? 0} />
        {group && sum ? (
          <span className={clsx("kin-call-meta", sum.failed > 0 && !sum.running && "text-danger-text")}>
            {sum.meta ?? ""}
          </span>
        ) : (
          <Meta step={first} state={state} open={open} now={now} seeBelow={seeBelow} />
        )}
      </Row>
      {seeBelow && approvalId && (
        <button type="button" className="kin-call-see" onClick={() => seeApproval(approvalId)}>
          {t("calls.seeBelow")}
        </button>
      )}
      {error && isAppQuota(error, `${first.label} ${first.target ?? ""}`) ? (
        <AppQuotaNote error={error} where={`${first.label} ${first.target ?? ""}`} />
      ) : (
        error && (
          <p key={error} className="kin-call-error">
            {error}
          </p>
        )
      )}
      {/* (#291) a connected app's quota is a sentence, not its error */}
      {body.mounted && (
        <div
          id={id}
          className="kin-fold kin-call-body"
          data-open={open ? "" : undefined}
          data-leaving={body.leaving ? "" : undefined}
        >
          {group ? (
            <ul className="kin-call-children" aria-label={sum!.label}>
              {steps.map((step, at) => (
                <Call key={step.id} steps={[step]} index={at} nested />
              ))}
            </ul>
          ) : (
            <CallBody step={first} />
          )}
        </div>
      )}
    </li>
  );
}

function GroupLabel({ label, state }: { label: string; state: StepState }) {
  return (
    <span
      key={state === "running" ? "live" : "settled"}
      className={clsx(
        "kin-call-label kin-swap min-w-0 truncate",
        state === "running" || state === "waiting" ? "text-fg" : "text-muted",
      )}
    >
      {state === "running" ? <ShimmerText>{label}</ShimmerText> : label}
    </span>
  );
}

/** The step timeline: a row per call (consecutive calls of one kind are one row), each arriving in turn. */
export function StepTimeline({ steps }: { steps: readonly WorkStep[] }) {
  const phone = usePhone();
  if (steps.length === 0) return null;
  return (
    <ol aria-label={t("calls.steps")} data-phone={phone ? "" : undefined} className="kin-steps my-1 flex flex-col">
      {groupCalls(steps).map((calls, index) => (
        <Call key={calls[0]!.id} steps={calls} index={index} />
      ))}
    </ol>
  );
}
