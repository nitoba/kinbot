// One helper in a team card (board "37 · Helpers · State sheet · Team"): face, name, the clock, what it is doing in a word and,
// when it has one, the line it is writing. Only what the record carries is drawn: no step, count or percentage is made up.
// The whole card opens the helper (`onOpen`, one seam for the panel of part 2); "See" on a card that needs the person is its own
// button, and goes to the approval card.
import { memo, useId, type ReactNode } from "react";
import { clsx } from "clsx";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  GitForkIcon,
  HandIcon,
  HourglassIcon,
  MessageCircleIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquareIcon,
  ChevronRightIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { useApp } from "../../store";
import { clock, coarse, helperElapsed, type HelperKind } from "../../lib/kinbot/helpers";
import { useClock } from "../../lib/kinbot/helperClock";
import { helperHref } from "../../lib/kinbot/helperOpen";
import { elapsed } from "../../lib/kinbot/workLog";
import { helperLine } from "../../lib/kinbot/helpers";
import type { LightMode } from "../../lib/kinbot/helperLight";
import type { HelperView } from "../../lib/kinbot/useHelperViews";
import type { Bot } from "../../lib/types";
import { HelperFace } from "./HelperFace";
import { HelperLight } from "./HelperLight";

const ICON: Record<HelperKind, typeof ActivityIcon> = {
  queued: HourglassIcon,
  starting: SparklesIcon,
  working: ActivityIcon,
  retrying: RefreshCwIcon,
  silent: ClockIcon,
  "needs-you": HandIcon,
  "waits-bot": MessageCircleIcon,
  waiting: HourglassIcon,
  done: CheckIcon,
  failed: CircleAlertIcon,
  stopped: SquareIcon,
  interrupted: SquareIcon,
};

/** It is at work and called helpers of its own: the row says so. */
const calledOthers = (view: HelperView) => view.state.kind === "working" && view.called > 0;

/** The word for a helper's state: what the status row says. A compact card has no room for the steps (`short`). */
export function statusText(view: HelperView, botName: string, short = false): string {
  const { kind, silentMs } = view.state;
  if (view.gone) return t("helper.status.gone");
  switch (kind) {
    case "queued":
      return t("helper.status.queued");
    case "starting":
      return t("helper.status.starting");
    case "working":
      return calledOthers(view) ? t("helper.status.called", { count: view.called }) : t("helper.status.working");
    case "retrying":
      return t("helper.status.retrying");
    case "silent":
      return t("helper.status.silent", { time: elapsed(coarse(silentMs ?? 0)) });
    case "needs-you":
      return view.machine ? t("helper.status.needsOn", { machine: view.machine }) : t("helper.status.needs");
    case "waits-bot":
      return t("helper.status.waitsBot", { bot: botName });
    case "waiting":
      return t("helper.status.waiting");
    case "done":
      return !short && view.record.steps && view.record.steps > 0
        ? t("helper.status.doneSteps", { count: view.record.steps })
        : t("helper.status.done");
    case "failed":
      return t("helper.status.failed");
    case "stopped":
      return t("helper.status.stopped");
    case "interrupted":
      return t("helper.status.interrupted");
  }
}

/** The line under the status: what it is writing, what it asks, its result or why it failed. Empty when it has nothing to say. */
export function lineText(view: HelperView, approval: string): string {
  const { kind } = view.state;
  const { record } = view;
  switch (kind) {
    case "needs-you":
      return approval || (view.question === "approval" ? t("helper.wantsApproval") : record.progress);
    case "done":
      return record.result || record.progress;
    case "failed":
      return record.progress || record.result;
    case "stopped":
    case "interrupted":
      return record.steps && record.steps > 0 ? t("helper.hadDone", { count: record.steps }) : record.progress;
    default:
      return record.progress;
  }
}

/** A finished helper's clock, or nothing. */
function StaticTime({ view }: { view: HelperView }) {
  const ms = helperElapsed(view.record, view.state.terminal, 0);
  return ms === null ? null : <time className="kin-hc-time">{clock(ms)}</time>;
}

/** A running helper's clock: one tick a second, only while it is on screen's tab. */
function LiveTime({ view }: { view: HelperView }) {
  const now = useClock(true);
  const ms = helperElapsed(view.record, false, now);
  return ms === null ? null : <time className="kin-hc-time">{clock(ms)}</time>;
}

export const HelperTime = ({ view }: { view: HelperView }) =>
  view.state.terminal || view.record.startedAt === null ? <StaticTime view={view} /> : <LiveTime view={view} />;

export type HelperCardProps = {
  view: HelperView;
  bot: Bot;
  botName: string;
  variant: "full" | "compact" | "one";
  /** The title of a lone helper's card: "Atlas called a helper" above the name. */
  lead?: string;
  /** Opens the helper's panel. `from` is the element that was used, so the focus can return to it when the panel closes. */
  onOpen: (id: string, from?: Element) => void;
  /** "See": the helper needs the person; opens its panel, where the request is. */
  onSee: (view: HelperView, from?: Element) => void;
  light: LightMode;
  lightDelay: number;
  onLightDone: (id: string) => void;
  awake: boolean;
  trunk: () => Element | null;
  tree: () => Element | null;
  /** The conversation is archived: nothing here acts, but it still opens. */
  quiet?: boolean;
  /** The card hangs from the team's trunk (a branch to it). False in the list of ten or more and for a lone helper. */
  hang?: boolean;
  /** Something at the end of the status row (a lone helper's Stop). */
  trailing?: ReactNode;
};

export const HelperCard = memo(function HelperCard(props: HelperCardProps) {
  const { view, bot, botName, variant, lead, onOpen, onSee, light, lightDelay, onLightDone, awake, trunk, tree } =
    props;
  const { kind } = view.state;
  const Icon = calledOthers(view) ? GitForkIcon : ICON[kind];
  const machines = useApp((s) => s.machines);
  const approval = useApp((s) =>
    kind === "needs-you" && view.childId ? pendingApprovalTitle(s.threadData[view.childId]?.items) : "",
  );
  const status = statusText(view, botName, variant === "compact");
  const line = variant === "compact" ? "" : lineText(view, approval);
  const href = helperHref(bot, view.target, machines);
  // The panel opens for every helper, even one whose conversation is gone: it still says what was asked and what it answered.
  const linked = !!view.target && !view.gone;
  const id = useId();
  const sub = view.machine ? t("helper.nOn", { n: view.n, machine: view.machine }) : t("helper.n", { n: view.n });
  const tone = kind === "needs-you" ? "warn" : kind === "failed" ? "danger" : kind === "done" ? "ok" : "live";
  const open = (event: { currentTarget: Element }) => {
    // A two-line card has no room for "See": the whole card goes to what the helper is asking (its panel either way).
    if (variant === "compact" && kind === "needs-you" && !props.quiet) onSee(view, event.currentTarget);
    else onOpen(view.id, event.currentTarget);
  };
  const common = {
    className: "kin-hc-open",
    title: view.name,
    "aria-label": t("helper.label", { name: view.name, status }),
    "aria-describedby": variant === "compact" ? undefined : `${id}-line`,
  };
  const name: ReactNode = linked ? (
    <a
      {...common}
      href={href}
      target={href?.startsWith("/api/") ? "_blank" : undefined}
      rel={href?.startsWith("/api/") ? "noreferrer" : undefined}
      onClick={(event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          open(event);
        }
      }}
    >
      {view.name}
    </a>
  ) : (
    <button type="button" {...common} onClick={open}>
      {view.name}
    </button>
  );
  return (
    <li
      className={clsx("kin-hc", props.quiet && "kin-hc-quiet")}
      data-variant={variant}
      data-kind={kind}
      data-tone={tone}
      data-helper={view.id}
      data-openable=""
      data-linked={linked ? "" : undefined}
    >
      <HelperLight
        mode={light}
        trunk={trunk}
        tree={tree}
        awake={awake}
        delay={lightDelay}
        onDone={() => onLightDone(view.id)}
      />
      {props.hang !== false && variant !== "one" ? <i className="kin-hc-branch" aria-hidden="true" /> : null}
      <div className="kin-hc-top">
        <span className="kin-hc-face" data-helper-face={view.id}>
          <HelperFace
            shape={view.shape}
            color={view.color}
            material={bot.material}
            kind={kind}
            size={variant === "compact" ? 30 : 36}
          />
        </span>
        <span className="kin-hc-who">
          {variant === "one" && lead ? (
            <small className="kin-hc-lead">{view.machine ? `${lead} · ${view.machine}` : lead}</small>
          ) : null}
          <b className="kin-hc-title">{name}</b>
          {variant !== "one" ? <small className="kin-hc-sub">{variant === "compact" ? status : sub}</small> : null}
        </span>
        <HelperTime view={view} />
        {variant === "one" ? <ChevronRightIcon size={16} className="kin-hc-chevron" aria-hidden="true" /> : null}
      </div>
      {variant !== "compact" && (
        <div className="kin-hc-status">
          <span className="kin-hc-ic" aria-hidden="true">
            <Icon size={15} />
          </span>
          <em
            className="kin-hc-word"
            data-shimmer={kind === "working" || kind === "retrying" || kind === "starting" ? "" : undefined}
          >
            {status}
          </em>
          {kind === "retrying" && view.state.attempt ? (
            <span className="kin-hc-try">{t("helper.status.retryCount", { n: view.state.attempt })}</span>
          ) : null}
          {props.trailing}
          {kind === "needs-you" && !props.quiet && view.seeable ? (
            <button
              type="button"
              className="kin-hc-see"
              aria-label={t("helper.seeLabel", { name: view.name })}
              onClick={(event) => onSee(view, event.currentTarget)}
            >
              {t("helper.see")}
            </button>
          ) : null}
        </div>
      )}
      {variant !== "compact" && (
        <div
          id={`${id}-line`}
          className="kin-hc-text"
          data-empty={line ? undefined : ""}
          data-live={kind === "working" || kind === "retrying" ? "" : undefined}
        >
          <span>{line}</span>
          {kind === "working" && line ? <u aria-hidden="true" /> : null}
        </div>
      )}
    </li>
  );
});

/** The title of the approval a helper's thread waits on, as plain text, or "". Read only while the card says it needs the person. */
function pendingApprovalTitle(items: Record<string, { type: string; status: string; title?: unknown }> | undefined) {
  if (!items) return "";
  for (const item of Object.values(items))
    if (item.type === "approval_request" && item.status !== "completed" && item.status !== "failed")
      return helperLine(item.title);
  return "";
}
