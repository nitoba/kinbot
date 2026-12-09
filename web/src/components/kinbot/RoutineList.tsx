// The Routines list ("Routine List" in docs/design): groups by how often a routine runs, and one row each with the
// bot's face, the routine's name, when it runs, its state, when it runs next and a switch in the bot's colour.
import { clsx } from "clsx";
import { ClockIcon, RepeatIcon, WebhookIcon, type IconComponent } from "../../icons";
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

const NEXT_TONE: Partial<Record<RoutineStatus, string>> = {
  failed: "text-danger-text",
  missed: "text-warn-text",
  "needs-you": "text-warn-text",
  blocked: "text-warn-text",
};

/** What the schedule text is about: a repeat, a webhook, or a single run. */
const WHEN_ICON: Record<string, { icon: IconComponent; label: string }> = {
  webhook: { icon: WebhookIcon, label: "On an event" },
  once: { icon: ClockIcon, label: "One time" },
};
const REPEAT = { icon: RepeatIcon, label: "Repeats" };

const FACE = { running: "working", "needs-you": "waiting", failed: "failed", missed: "sleeping" } as const;

function Row({
  view,
  now,
  zone,
  selected,
  rows,
  offline,
  pending,
  onSelect,
  onToggle,
}: {
  view: RoutineView;
  now: number;
  zone: string;
  selected: boolean;
  rows: RoutinesLayout["rows"];
  offline: boolean;
  pending: boolean;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const { bot, status } = view;
  const { icon: WhenIcon, label: whenLabel } = WHEN_ICON[view.task.schedule.type] ?? REPEAT;
  const stacked = rows === "stacked";
  return (
    <div
      data-routine={view.id}
      data-status={status}
      data-rows={rows}
      style={botTokens(bot.color)}
      data-selected={selected ? "" : undefined}
      className={clsx(
        "kin-routine-row flex items-center gap-3 rounded-xl border px-3.5 py-3",
        // A failure stays red; the routine open in the editor is marked in its bot's colour.
        status === "failed"
          ? "border-danger"
          : status === "missed"
            ? "border-dashed border-warn"
            : selected
              ? "border-bot"
              : "border-line",
        selected ? "bg-fill-2" : "bg-fill-1",
      )}
    >
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
      >
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={32}
          state={status in FACE ? FACE[status as keyof typeof FACE] : "idle"}
        />
        {/* The name keeps a minimum beside the columns (#148); stacked, the row is narrow enough to give it all. */}
        <span data-routine-text="" className="min-w-0 flex-1" style={stacked ? undefined : { minWidth: TITLE_MIN_PX }}>
          <span
            data-routine-title=""
            className={clsx(
              "font-display block truncate text-[14px] leading-5 font-semibold",
              !view.enabled && "text-muted",
            )}
          >
            {view.title}
          </span>
          <span className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4">
            <WhenIcon size={12} role="img" aria-label={whenLabel} className="shrink-0 self-center text-text-subtle" />
            <span className="min-w-0 truncate text-muted">{view.when}</span>
            <span aria-hidden="true" className="text-text-placeholder">
              ·
            </span>
            <span className="font-display shrink-0 font-semibold text-bot-text">{bot.name}</span>
          </span>
          {stacked && (
            <span className="mt-1.5 flex min-w-0 items-center gap-2">
              <StatusChip status={status} />
              <span className={clsx("min-w-0 flex-1 truncate text-[12px]", NEXT_TONE[status] ?? "text-muted")}>
                {view.next}
              </span>
              <RoutineHealth taskId={view.id} title={view.title} now={now} zone={zone} className="shrink-0" />
            </span>
          )}
        </span>
        {!stacked && (
          <>
            <span className="flex shrink-0 items-center justify-end" style={{ width: ROW_COLUMNS.health }}>
              <RoutineHealth taskId={view.id} title={view.title} now={now} zone={zone} />
            </span>
            <span className="flex shrink-0 items-center" style={{ width: ROW_COLUMNS.status }}>
              <StatusChip status={status} />
            </span>
            {/* The next run gives way first: it shrinks and wraps to two lines before the name loses its room. */}
            <span
              className={clsx("line-clamp-2 text-[12px] leading-4", NEXT_TONE[status] ?? "text-muted")}
              style={{ flex: `0 1 ${ROW_COLUMNS.next}px`, minWidth: ROW_COLUMNS.nextMin }}
            >
              {view.next}
            </span>
          </>
        )}
      </button>
      <BotSwitch
        checked={view.enabled}
        busy={pending}
        disabled={offline || pending}
        label={`Routine enabled: ${view.title}`}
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
  offline: boolean;
  pending: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onToggle: (view: RoutineView, enabled: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`routines-${group.id}`} className="flex flex-col gap-2">
          <h2 id={`routines-${group.id}`} className="px-1.5 pt-2 pb-0.5 text-[11.5px] font-medium text-muted">
            {group.label}
          </h2>
          {group.views.map((view) => (
            <Row
              key={view.id}
              view={view}
              now={now}
              zone={zone}
              selected={view.id === selectedId}
              rows={rows}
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
