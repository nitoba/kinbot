// The reserve model in a conversation (#423, boards hPxqn and kRZJr): the bot went to another model and why, came back, stopped in
// the middle, waits with the message kept, or couldn't go. Only the newest card acts; an older one is history. In rooms and in a
// routine's history the same facts are one card each.
import { useMemo, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import {
  A_GAP,
  A_HELPER,
  A_TOOL,
  modelName,
  type PlanProvider,
  type ReserveEvent,
} from "../../../../shared/reserve.mts";
import type { ModelSelection } from "../../../../shared/model.mts";
import {
  ArrowLeftRightIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  CpuIcon,
  HourglassIcon,
  LockIcon,
  RepeatIcon,
  Undo2Icon,
  UsersIcon,
  XIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useChatModel } from "../../lib/kinbot/chatModel";
import { reserveAction, useReserve, useReserveThread } from "../../lib/kinbot/reserve";
import { asksPerson } from "../../lib/kinbot/reserveWaits";
import { planName, when } from "../../lib/kinbot/reserveModel";
import type { Bot, ScheduledTask } from "../../lib/types";
import { interrupt, openSettings, useApp } from "../../store";
import { ModelPicker } from "../ModelPicker";
import { ProviderFlowDialog } from "./ProviderFlow";
import { RowCard } from "./Receipt";
import { richButton } from "./richButton";
import { IconTile, Settle } from "./RichCard";

type Shown = {
  icon: ReactNode;
  title: string;
  text: string;
  tone?: "warn" | "danger";
  look: "switch" | "done" | "plain" | "warn" | "danger";
  actions?: ReactNode;
};

/** What accounts and models are called: as T3 offers them now, or as the gateway last knew one it doesn't (it asks to sign in). */
function useNames(): readonly PlanProvider[] {
  const providers = useApp((state) => state.providers) as readonly PlanProvider[];
  const known = useReserve((state) => state.view?.names);
  return useMemo(() => {
    const has = new Set(providers.map((entry) => entry.instanceId));
    return [...providers, ...(known ?? []).filter((entry) => !has.has(entry.instanceId))];
  }, [providers, known]);
}
const accountName = (names: readonly PlanProvider[], selection: ModelSelection) =>
  planName(
    names.find((entry) => entry.instanceId === selection.instanceId),
    selection.instanceId,
  );

function Action({
  threadId,
  action,
  variant = "outline",
  children,
  going,
  busyText,
}: {
  threadId: string;
  /** What the button says while it is on its way, and why when the bot is answering. */
  going?: string;
  busyText?: string;
  action: () => Promise<unknown>;
  variant?: "primary" | "outline";
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"busy" | "sent" | "failed" | null>(null);
  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await action();
    } catch (error) {
      const { code } = error as { code?: string };
      setFailed(code === "busy" ? "busy" : code === "already-sent" ? "sent" : "failed");
    }
    setBusy(false);
  };
  return (
    <>
      <button
        type="button"
        data-thread={threadId}
        className={richButton(variant)}
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => void run()}
      >
        {(busy && going) || children}
      </button>
      {failed && (
        <span role="alert" className="rsv-card-failed">
          {(failed === "busy" && busyText) ||
            t(failed === "sent" ? "reserve.card.alreadySent" : "reserve.card.actionFailed")}
        </span>
      )}
    </>
  );
}

const otherTrigger = (open: () => void) => (
  <button type="button" aria-haspopup="dialog" className={richButton("primary")} onClick={open}>
    {t("reserve.card.other")}
  </button>
);
function OtherModel({ bot, threadId }: { bot: Bot; threadId: string }) {
  const { model, change } = useChatModel(bot, threadId);
  return <ModelPicker value={model} onChange={change} title={t("reserve.card.other")} trigger={otherTrigger} />;
}

const FAILED = {
  "sign-in": "reserve.card.failed.signIn",
  isolation: "reserve.card.failed.isolation",
  "no-price": "reserve.card.failed.noPrice",
  gone: "reserve.card.failed.gone",
  "not-allowed": "reserve.card.failed.notAllowed",
  "needs-limit": "reserve.card.failed.needsLimit",
  "no-meter": "reserve.card.failed.noMeter",
  "no-cost": "reserve.card.failed.noCost",
  refused: "reserve.card.failed.refused",
} as const;
/** Why it came back early, in words of its own; the plan's renewal is the usual reason and says so. */
const BACK = {
  "sign-in": "reserve.card.back.signIn",
  isolation: "reserve.card.back.isolation",
  "no-price": "reserve.card.back.noPrice",
  gone: "reserve.card.back.gone",
  "not-allowed": "reserve.card.back.notAllowed",
  "needs-limit": "reserve.card.back.needsLimit",
  "no-meter": "reserve.card.back.noMeter",
  "no-cost": "reserve.card.back.noCost",
} as const;

export function ReserveCard({
  event,
  bot,
  threadId,
  readOnly,
}: {
  event: ReserveEvent;
  bot: Bot;
  threadId: string;
  readOnly?: boolean;
}) {
  const names = useNames();
  const now = useReserveThread(threadId);
  const running = useApp((state) => state.threads[threadId]?.activeRunId);
  const [signIn, setSignIn] = useState(false);
  const last = now?.events.at(-1)?.id === event.id;
  const acts = last && !readOnly;
  const model = modelName(names, event.to);
  const plan = accountName(names, event.from);
  const name = bot.name;

  const shown = ((): Shown => {
    switch (event.kind) {
      case "switched": {
        const on = last && !!now?.on;
        if (event.runId) {
          const going = on && !!running;
          return {
            look: "plain",
            icon: <RepeatIcon size={19} />,
            title: t("reserve.card.midway", { plan }),
            text: t(going ? "reserve.card.midwayText" : "reserve.card.midwayDone", { bot: name, model }),
            actions:
              acts &&
              (going ? (
                <Action threadId={threadId} action={() => interrupt(threadId)}>
                  {t("reserve.card.stop")}
                </Action>
              ) : (
                on && <GoBack threadId={threadId} bot={name} />
              )),
          };
        }
        const { why, renewsAt } = event;
        const says = () => {
          if (why.kind === "stopped") {
            if (!on) return t("reserve.card.pastOut", { plan });
            return renewsAt
              ? t("reserve.card.out", { plan, bot: name, when: when(renewsAt) })
              : t("reserve.card.outNoTime", { plan, bot: name });
          }
          const percent = Math.floor(why.percent);
          if (!on) return t("reserve.card.past", { plan, percent });
          return renewsAt
            ? t("reserve.card.percent", { plan, percent, bot: name, when: when(renewsAt) })
            : t("reserve.card.percentNoTime", { plan, percent, bot: name });
        };
        return {
          look: "switch",
          icon: <ArrowLeftRightIcon size={19} />,
          title: t("reserve.card.switched", { bot: name, model }),
          text: says(),
          actions: acts && on && !running && <GoBack threadId={threadId} bot={name} />,
        };
      }
      case "back":
        // Here `from` is the reserve it left and `to` its own model, back again.
        return {
          look: "done",
          icon: <CircleCheckIcon size={19} />,
          title: t("reserve.card.back", { bot: name, model }),
          text: (() => {
            const home = accountName(names, event.to);
            if (event.why === "asked") return t("reserve.card.backAsked", { bot: name });
            if (event.why === "off") return t("reserve.card.backOff", { bot: name });
            if (event.why === "reserve-out")
              return t("reserve.card.backOut", { model: modelName(names, event.from), bot: name, plan: home });
            if (event.why in BACK)
              return t(BACK[event.why as keyof typeof BACK], { model: modelName(names, event.from), bot: name });
            return t("reserve.card.backText", { plan: home, bot: name, count: event.answers });
          })(),
        };
      case "waiting": {
        const waits = now?.waiting?.runId === event.runId;
        if (!waits)
          return {
            look: "done",
            icon: <CircleCheckIcon size={19} />,
            title: t("reserve.card.sent", { bot: name }),
            text: t("reserve.card.sentText"),
          };
        if (event.ask === "paused" && event.yes)
          return {
            look: "warn",
            tone: "warn",
            icon: <HourglassIcon size={19} />,
            title: t("reserve.card.keptForBot"),
            text: t("reserve.card.keptForBotText", { bot: name }),
            actions: !readOnly && (
              <Action threadId={threadId} action={() => reserveAction(threadId, "cancel")}>
                {t("reserve.card.cancel")}
              </Action>
            ),
          };
        if (event.unsure || event.ask) {
          const stopped = accountName(names, event.stopped ?? event.from);
          const tools = (event.unsure ?? []).filter((tool) => tool !== A_GAP);
          const [title, text] = event.ask
            ? event.ask === "again"
              ? [t("reserve.card.again", { plan: stopped }), t("reserve.card.againText", { bot: name })]
              : event.ask === "paused"
                ? [t("reserve.card.wasPaused"), t("reserve.card.wasPausedText", { bot: name })]
                : [t("reserve.card.stuck"), t("reserve.card.stuckText", { bot: name })]
            : tools.length
              ? [
                  t("reserve.card.unsure", { plan: stopped }),
                  t("reserve.card.unsureText", { bot: name, tools: fmt.list(tools.map(toolWords)) }),
                ]
              : [t("reserve.card.gap", { plan: stopped }), t("reserve.card.gapText", { bot: name })];
          return {
            look: "warn",
            tone: "warn",
            icon: event.ask ? <RepeatIcon size={19} /> : <CircleHelpIcon size={19} />,
            title,
            text,
            actions: !readOnly && (
              <>
                <Action threadId={threadId} variant="primary" action={() => reserveAction(threadId, "resume")}>
                  {t(
                    event.ask === "stuck" || event.ask === "paused"
                      ? "reserve.card.retry"
                      : event.ask
                        ? "reserve.card.goOnAgain"
                        : "reserve.card.goOn",
                  )}
                </Action>
                <Action threadId={threadId} action={() => reserveAction(threadId, "cancel")}>
                  {t("reserve.card.cancel")}
                </Action>
              </>
            ),
          };
        }
        return {
          look: "warn",
          tone: "warn",
          icon: <HourglassIcon size={19} />,
          title: event.until
            ? t("reserve.card.waits", { bot: name, when: when(event.until, "until") })
            : t("reserve.card.waitsNoTime", { bot: name }),
          text:
            event.to.instanceId === event.from.instanceId && event.to.model === event.from.model
              ? t("reserve.card.waitsAlone", { plan })
              : t("reserve.card.waitsText", { plan, model }),
          actions: !readOnly && (
            <>
              <OtherModel bot={bot} threadId={threadId} />
              <Action threadId={threadId} action={() => reserveAction(threadId, "cancel")}>
                {t("reserve.card.cancel")}
              </Action>
            </>
          ),
        };
      }
      case "cancelled":
        return {
          look: "plain",
          icon: <XIcon size={19} />,
          title: t("reserve.card.cancelled"),
          text: t("reserve.card.cancelledText", { bot: name }),
        };
      case "expired":
        return {
          look: "plain",
          icon: <HourglassIcon size={19} />,
          title: t("reserve.card.cancelled"),
          text: t(event.overtaken ? "reserve.card.overtakenText" : "reserve.card.expiredText", { bot: name }),
        };
      case "failed":
        return {
          look: "danger",
          tone: "danger",
          icon: <CircleAlertIcon size={19} />,
          title: t("reserve.card.failed", { model }),
          text: t(FAILED[event.problem as keyof typeof FAILED] ?? "reserve.card.failed.other", {
            plan: accountName(names, event.to),
          }),
          actions:
            acts &&
            (event.problem === "sign-in" ? (
              <>
                <button type="button" className={richButton("outline")} onClick={() => setSignIn(true)}>
                  {t("reserve.signIn")}
                </button>
                <Action threadId={threadId} action={() => reserveAction(threadId, "ready")}>
                  {t("reserve.card.retry")}
                </Action>
              </>
            ) : event.problem !== "refused" && event.problem !== "busy" ? (
              <button type="button" className={richButton("outline")} onClick={() => openSettings("usage")}>
                {t("reserve.card.chooseReserve")}
              </button>
            ) : (
              <Action threadId={threadId} action={() => reserveAction(threadId, "ready")}>
                {t("reserve.card.retry")}
              </Action>
            )),
        };
    }
  })();
  return (
    <Settle stateKey={`${shown.look}:${shown.title}`}>
      <ReserveRow shown={shown} state={event.kind} label={shown.title} />
      {signIn && (
        <ProviderFlowDialog providerId={event.to.instanceId} kind="sign-in" onClose={() => setSignIn(false)} />
      )}
    </Settle>
  );
}

/** `gmail.send_email`, as people read it: “gmail · send email”. */
export const toolWords = (tool: string) => {
  if (tool === A_HELPER) return t("reserve.card.helper");
  if (tool === A_TOOL) return t("reserve.card.tool");
  return `“${tool
    .replace(/^mcp__/u, "")
    .split(/__|\./u)
    .map((part) => part.replaceAll("_", " "))
    .join(" · ")}”`;
};

function GoBack({ threadId, bot }: { threadId: string; bot: string }) {
  return (
    <Action
      threadId={threadId}
      action={() => reserveAction(threadId, "back")}
      going={t("reserve.card.goingBack")}
      busyText={t("reserve.card.goBackBusy", { bot })}
    >
      <Undo2Icon size={15} aria-hidden="true" /> {t("reserve.card.goBack")}
    </Action>
  );
}

function ReserveRow({
  shown,
  state,
  label,
  children,
}: {
  shown: Shown;
  state: string;
  label: string;
  children?: ReactNode;
}) {
  return (
    <RowCard
      tone={shown.tone}
      aria-label={label}
      data-reserve-card={state}
      data-look={shown.look}
      className="rsv-row"
      tile={
        <IconTile tint={shown.look === "danger" ? "danger" : shown.look === "done" ? "success" : "tint"}>
          {shown.icon}
        </IconTile>
      }
      title={shown.title}
      subtitle={shown.text}
      aside={shown.actions || undefined}
    >
      {children}
    </RowCard>
  );
}

/** Above a room's composer: which of its bots are on their reserve, and which wait. Nothing when all are as usual. */
export function RoomReserve({ members }: { members: readonly { slug: string; threadId?: string | null }[] }) {
  const view = useReserve((state) => state.view);
  const bots = useApp((state) => state.bots);
  const names = useNames();
  const [open, setOpen] = useState(false);
  const rows = members.flatMap((member) => {
    const thread = member.threadId ? view?.threads[member.threadId] : undefined;
    return thread?.on || thread?.waiting
      ? [{ name: bots[member.slug]?.name ?? member.slug, slug: member.slug, thread }]
      : [];
  });
  if (!rows.length) return null;
  const on = rows.filter((row) => !row.thread.waiting);
  const waiting = rows.filter((row) => row.thread.waiting);
  const whose = (list: typeof rows) => ({ names: fmt.list(list.map((row) => row.name)), count: list.length });
  const until = waiting.map((row) => row.thread.waiting!.until).filter((at) => at !== null);
  const waits = !waiting.length
    ? null
    : until.length === waiting.length
      ? t("reserve.room.waiting", { ...whose(waiting), when: when(Math.max(...until)) })
      : t("reserve.room.waitingNoTime", whose(waiting));
  return (
    <div className="rsv-room">
      <ReserveRow
        state="room"
        label={t("reserve.title")}
        shown={{
          look: on.length ? "plain" : "warn",
          tone: on.length ? undefined : "warn",
          icon: on.length ? <UsersIcon size={19} /> : <HourglassIcon size={19} />,
          title: on.length ? t("reserve.room.on", whose(on)) : t("reserve.room.waitingTitle", whose(waiting)),
          text: waits ?? t("reserve.room.back", { count: on.length }),
          actions: (
            <button type="button" className={richButton("outline")} aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t("reserve.room.hide") : t("reserve.room.see")}
            </button>
          ),
        }}
      >
        {open && (
          <ul className="rsv-room-list kin-swap">
            {rows.map(({ slug, name, thread }) => {
              const at = thread.waiting ? thread.waiting.until : thread.on!.renewsAt;
              const model = thread.on && modelName(names, thread.on.to);
              return (
                <li key={slug}>
                  <strong>{name}</strong>
                  <span>
                    {asksPerson(thread.waiting)
                      ? t(thread.waiting!.unsure ? "reserve.reply.asks" : "reserve.reply.again", { name })
                      : thread.waiting
                        ? at
                          ? t("reserve.card.waits", { bot: name, when: when(at, "until") })
                          : t("reserve.card.waitsNoTime", { bot: name })
                        : at
                          ? t("reserve.room.row", { model: model!, when: when(at) })
                          : model}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </ReserveRow>
    </div>
  );
}

/** For a person who doesn't look after Kinbot: which bots answer in another model for now, and nothing to press. */
export function OthersReserve({ members }: { members: readonly { name: string; otherModel?: boolean }[] }) {
  const away = members.filter((member) => member.otherModel);
  if (!away.length) return null;
  const title = t("reserve.others.title", { names: fmt.list(away.map((member) => member.name)), count: away.length });
  return (
    <div className="rsv-room">
      <ReserveRow
        state="others"
        label={title}
        shown={{ look: "plain", icon: <LockIcon size={18} />, title, text: t("reserve.others.text") }}
      />
    </div>
  );
}

/** In a routine's history: its last run was made on the reserve. */
export function RoutineReserve({ task, onOpen }: { task: ScheduledTask; onOpen?: () => void }) {
  const names = useNames();
  const run = useReserve((state) => state.view?.runs.findLast((entry) => entry.taskId === task.id));
  if (!run || !task.lastRunAt || Date.parse(task.lastRunAt) !== run.at) return null;
  const plan = accountName(names, run.from);
  const time = fmt.date(run.at, "time");
  const title = t("reserve.routine.title", { title: task.title, model: modelName(names, run.to) });
  return (
    <ReserveRow
      state="routine"
      label={title}
      shown={{
        look: "plain",
        icon: <CalendarClockIcon size={19} />,
        title,
        text:
          run.percent === null
            ? t("reserve.routine.textNoPercent", { plan, time })
            : t("reserve.routine.text", { plan, percent: Math.floor(run.percent), time }),
        actions: onOpen && (
          <button type="button" className={richButton("outline")} onClick={onOpen}>
            {t("reserve.routine.see")}
          </button>
        ),
      }}
    />
  );
}

/** The reserve model a conversation is on, by its name; null on its own. */
export function useReserveModel(threadId: string | null | undefined): string | null {
  const names = useNames();
  const on = useReserveThread(threadId)?.on;
  return on ? modelName(names, on.to) : null;
}

/** "GPT-5 · reserve" at the top of the conversation. */
export function ReserveChip({ threadId }: { threadId: string | null | undefined }) {
  const model = useReserveModel(threadId);
  if (!model) return null;
  return (
    <span className="rsv-chip kin-swap" title={t("reserve.chipTitle")}>
      <CpuIcon size={13} aria-hidden="true" />
      <span>{t("reserve.chip", { model })}</span>
    </span>
  );
}

/** "Reserve" beside a chat in a list. */
export function ReserveBadge({ threadId, className }: { threadId: string; className?: string }) {
  const on = useReserveThread(threadId)?.on;
  if (!on) return null;
  return (
    <span className={clsx("rsv-badge kin-swap", className)} title={t("reserve.chipTitle")}>
      {t("reserve.badge")}
    </span>
  );
}
