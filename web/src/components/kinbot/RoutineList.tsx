// The Routines list ("30 · Routines" in docs/design): groups by how often a routine runs, and one row each with the
// bot's face, the routine's name and when it runs, its last seven runs as dots, when it runs next (in the colour of its
// state) and a switch in the bot's colour. The state is the colour and the words of that last column, and it is said
// to a screen reader too (`sr-only`); there is no chip.
import { clsx } from "clsx";
import { ClockIcon, RepeatIcon, WebhookIcon, type IconComponent } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { STATUS_LABEL, type RoutineGroup, type RoutineStatus, type RoutineView } from "../../lib/kinbot/routines";
import { ROW_COLUMNS, TITLE_MIN_PX, type RoutinesLayout } from "../../lib/kinbot/routinesLayout";
import { Avatar } from "../Avatar";
import { BotSwitch } from "./BotSwitch";
import { RoutineHealth } from "./RoutineHealth";
import { ShimmerText } from "./Shimmer";

/** The chip's look by state. "Needs you" is amber on every bot; "Running now" is the bot's own colour. */
const CHIP: Record<RoutineStatus, string> = {
  "on-schedule": "bg-success-bg text-success-text",
  running: "bg-bot-bg text-bot-text",
  failed: "bg-danger-bg text-danger-text",
  missed: "bg-warn-bg text-warn-text",
  "needs-you": "bg-warn-bg text-warn-text",
  paused: "bg-fill-2 text-muted",
  blocked: "bg-warn-bg text-warn-text",
};

/** A routine's state as a small tag: the Home page and the editor's banners use it. */
export function StatusChip({ status }: { status: RoutineStatus }) {
  return (
    <span
      key={status}
      data-status={status}
      className={clsx(
        "kin-tag tabular inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap",
        CHIP[status],
      )}
    >
      {status === "on-schedule" && <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />}
      {status === "running" ? <ShimmerText>{STATUS_LABEL[status]}</ShimmerText> : STATUS_LABEL[status]}
    </span>
  );
}

/** The colour of the last column by state; the soonest routine that is on schedule reads green. */
const NEXT_TONE: Partial<Record<RoutineStatus, string>> = {
  failed: "text-danger-text",
  missed: "text-warn-text",
  "needs-you": "text-warn-text",
  blocked: "text-warn-text",
  running: "text-bot-text",
};

/** What the schedule text is about: a repeat, a webhook, or a single run. */
const WHEN_ICON: Record<string, { icon: IconComponent; label: "routines.when.event" | "routines.when.once" }> = {
  webhook: { icon: WebhookIcon, label: "routines.when.event" },
  once: { icon: ClockIcon, label: "routines.when.once" },
};
const REPEAT = { icon: RepeatIcon, label: "routines.when.repeats" } as const;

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
  const { icon: WhenIcon, label: whenLabel } = WHEN_ICON[view.task.schedule.type] ?? REPEAT;
  const stacked = rows === "stacked";
  const tone = NEXT_TONE[status] ?? (soonest && status === "on-schedule" ? "text-success-text" : "text-muted");
  const next = (
    <>
      <span className="sr-only">{STATUS_LABEL[status]}: </span>
      {view.next}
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
        "kin-routine-row routine-row flex items-center gap-3 rounded-2xl border px-3.5 py-3",
        // A failure stays red; a missed run is dashed amber; the routine open in the editor is marked in its bot's colour.
        status === "failed"
          ? "border-danger"
          : status === "missed"
            ? "border-dashed border-warn"
            : selected
              ? "border-bot"
              : "border-line",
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
              "font-display block truncate text-[15px] leading-5 font-semibold",
              !view.enabled && "text-muted",
            )}
          >
            {view.title}
          </span>
          {(!stacked || !phone) && (
            <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px]">
              <span className="font-display shrink-0 font-semibold text-bot-text">{bot.name}</span>
              <span aria-hidden="true" className="text-text-placeholder">
                ·
              </span>
              <WhenIcon
                size={12}
                role="img"
                aria-label={t(whenLabel)}
                className="shrink-0 self-center text-text-subtle"
              />
              <span className="min-w-0 truncate text-muted">{view.when}</span>
            </span>
          )}
          {stacked && (
            <span className="mt-0.5 flex min-w-0 items-center gap-2.5 text-[13px] leading-5">
              <span className={clsx("min-w-0 truncate", tone)}>{next}</span>
              <RoutineHealth taskId={view.id} title={view.title} now={now} zone={zone} className="shrink-0" />
            </span>
          )}
        </span>
        {!stacked && (
          <>
            <span className="flex shrink-0 items-center justify-end" style={{ width: ROW_COLUMNS.health }}>
              <RoutineHealth taskId={view.id} title={view.title} now={now} zone={zone} />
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
        disabled={offline || pending}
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
