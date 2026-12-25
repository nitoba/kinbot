// The Routines list ("30 · Routines" in docs/design): groups by how often a routine runs, and one row each with the
// bot's face, the routine's name and when it runs, its last seven runs as dots, when it runs next (in the colour of its
// state) and a switch in the bot's colour. The state is the colour and the words of that last column, and it is said
// to a screen reader too (`sr-only`); there is no chip.
import { clsx } from "clsx";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { botCapKey, isCapPaused, routineCapKey } from "../../lib/kinbot/spend";
import { useRoutineEnds } from "../../lib/kinbot/routineEnds";
import { usePauseOf } from "../../lib/kinbot/usePause";
import { useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import { STATUS_LABEL, type RoutineGroup, type RoutineStatus, type RoutineView } from "../../lib/kinbot/routines";
import { ROW_COLUMNS, TITLE_MIN_PX, type RoutinesLayout } from "../../lib/kinbot/routinesLayout";
import { Avatar } from "../Avatar";
import { BotSwitch } from "./BotSwitch";
import { RoutineHealth } from "./RoutineHealth";
import { ShimmerText } from "./Shimmer";

/** The colour of the last column by state; the soonest routine that is on schedule reads green. */
const NEXT_TONE: Partial<Record<RoutineStatus, string>> = {
  failed: "text-danger-text",
  missed: "text-warn-text",
  "needs-you": "text-warn-text",
  blocked: "text-warn-text",
  running: "text-bot-text",
};

const FACE = { running: "working", "needs-you": "waiting", failed: "failed", missed: "sleeping" } as const;

function Row({
  view,
  now,
  zone,
  selected,
  soonest,
  rows,
  phone,
  offline,
  pending,
  onSelect,
  onToggle,
}: {
  view: RoutineView;
  now: number;
  zone: string;
  selected: boolean;
  soonest: boolean;
  rows: RoutinesLayout["rows"];
  /** On a phone the row is the board's two lines: the name, then when it runs next and its last runs. */
  phone: boolean;
  offline: boolean;
  pending: boolean;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const { bot, status } = view;
  // A limit that stopped the routine is why it is paused; the person didn't pause it.
  const limited = useSpend(
    (s) =>
      status === "paused" &&
      (isCapPaused(s.view?.caps[routineCapKey(view.id)]) || isCapPaused(s.view?.caps[botCapKey(bot.slug)])),
  );
  const held = usePauseOf(bot.slug)?.held.includes(view.id) === true; // off because its bot is
  const end = useRoutineEnds((s) => s.ends[view.id]);
  const ended = end?.phase === "over" || end?.phase === "failed";
  const stacked = rows === "stacked";
  const tone =
    limited || held
      ? "text-warn-text"
      : (NEXT_TONE[status] ?? (soonest && status === "on-schedule" ? "text-success-text" : "text-muted"));
  const next = (
    <>
      {/* The colour's meaning, said; not where the words already are the state. */}
      {!ended && (status === "failed" || status === "on-schedule" || status === "running") && (
        <span className="sr-only">{STATUS_LABEL[status]}: </span>
      )}
      {ended
        ? t(end!.phase === "over" ? "end.list" : "end.listFailed")
        : held
          ? t("pause.routineHeld", { name: bot.name })
          : limited
            ? t("routines.next.pausedLimit")
            : status === "paused" && !view.author?.paused
              ? t("routines.next.paused")
              : view.next}
    </>
  );
  return (
    <div
      data-routine={view.id}
      data-status={status}
      data-rows={rows}
      style={botTokens(bot.color)}
      data-selected={selected ? "" : undefined}
      className={clsx(
        "kin-routine-row routine-row",
        selected && "border-bot",
        // The routine open in the editor is marked in its bot's colour; a state is the colour of the last column's words.
        !view.enabled && !selected && "opacity-90",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3.5 rounded-xl text-left"
      >
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={stacked ? 40 : 44}
          state={status in FACE ? FACE[status as keyof typeof FACE] : "idle"}
        />
        {/* The name keeps a minimum beside the columns (#148); stacked, the row is narrow enough to give it all. */}
        <span data-routine-text="" className="min-w-0 flex-1" style={stacked ? undefined : { minWidth: TITLE_MIN_PX }}>
          <span
            data-routine-title=""
            className={clsx(
              "kf-two font-display block truncate text-[15px] leading-5 font-semibold",
              !view.enabled && "text-muted",
            )}
          >
            {view.title}
          </span>
          {(!stacked || !phone) && (
            <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px]">
              <span className="max-w-[65%] shrink-0 truncate font-display font-semibold text-bot-text">{bot.name}</span>
              <span aria-hidden="true" className="text-text-placeholder">
                ·
              </span>
              <span className="min-w-0 truncate text-muted">{view.when}</span>
            </span>
          )}
          {stacked && (
            <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 text-[13px] leading-5">
              <span className={clsx("min-w-0 truncate", tone)}>{next}</span>
              <RoutineHealth taskId={view.id} title={view.title} now={now} zone={zone} className="shrink-0" />
            </span>
          )}
        </span>
        {!stacked && (
          <>
            <span className="flex shrink-0 items-center justify-end" style={{ width: ROW_COLUMNS.health }}>
              <RoutineHealth places taskId={view.id} title={view.title} now={now} zone={zone} />
            </span>
            {/* The next run gives way first: it shrinks and wraps to two lines before the name loses its room. */}
            <span
              data-next=""
              className={clsx("line-clamp-2 text-right text-[13px] leading-4", tone)}
              style={{ flex: `0 1 ${ROW_COLUMNS.next}px`, minWidth: ROW_COLUMNS.nextMin }}
            >
              {status === "running" ? <ShimmerText>{next}</ShimmerText> : next}
            </span>
          </>
        )}
      </button>
      <BotSwitch
        checked={view.enabled}
        busy={pending}
        disabled={offline || pending || !!view.author?.paused}
        label={t("routines.enabled", { title: view.title })}
        onChange={onToggle}
      />
    </div>
  );
}

export function RoutineList({
  groups,
  now,
  zone,
  selectedId,
  rows,
  phone = false,
  offline,
  pending,
  onSelect,
  onToggle,
}: {
  groups: RoutineGroup[];
  now: number;
  zone: string;
  selectedId: string | null;
  rows: RoutinesLayout["rows"];
  phone?: boolean;
  offline: boolean;
  pending: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onToggle: (view: RoutineView, enabled: boolean) => void;
}) {
  useWatchSpend({ passive: true }); // a routine its spending limit paused says so
  // The routine that runs soonest, among those on schedule: its time reads green.
  const soonest = groups
    .flatMap((group) => group.views)
    .filter((view) => view.status === "on-schedule" && view.task.nextRunAt && Date.parse(view.task.nextRunAt) >= now)
    .toSorted((a, b) => (a.task.nextRunAt as string).localeCompare(b.task.nextRunAt as string))[0]?.id;
  return (
    <div className="flex flex-col gap-2.5">
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`routines-${group.id}`} className="flex flex-col gap-2.5">
          <h2 id={`routines-${group.id}`} className="px-1.5 pt-3 pb-0.5 text-[13px] font-medium text-muted">
            {group.label}
          </h2>
          {group.views.map((view) => (
            <Row
              key={view.id}
              view={view}
              now={now}
              zone={zone}
              selected={view.id === selectedId}
              soonest={view.id === soonest}
              rows={rows}
              phone={phone}
              offline={offline}
              pending={pending.has(view.id)}
              onSelect={() => onSelect(view.id)}
              onToggle={(enabled) => onToggle(view, enabled)}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
