// "This week" on the Routines page ("30 · Routines"): the seven days, each routine at its time in its bot's colour, and
// what worked or failed on the days that have passed. The plan is `lib/kinbot/routineWeek.ts`; this file draws it. Where the
// strip is narrow (a phone, or a list with the editor beside it) a day is its number and a dot for each run, which is the
// phone board's way; the container query in routines-work.css makes the switch, so the markup holds both.
import { CalendarDaysIcon, CheckIcon, EllipsisIcon, HandIcon, MinusIcon, XIcon } from "../../icons";
import { useMemo } from "react";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { useRoutineHealth } from "../../lib/kinbot/routineHealthStore";
import { buildWeek, type Week, type WeekEntry, type WeekState } from "../../lib/kinbot/routineWeek";
import { monthName, weekdayName, type RoutineView } from "../../lib/kinbot/routines";
import { Avatar } from "../Avatar";
import { Skeleton } from "./Shimmer";

/** "Dec 7 – 13", "7 a 13 de dezembro": the days the strip covers. */
export function weekRange({ from, to }: Pick<Week, "from" | "to">) {
  return from.month === to.month
    ? t("routines.week.sameMonth", { from: from.day, to: to.day, month: monthName(from.month) })
    : t("routines.week.crossMonth", {
        from: t("routines.date", { month: monthName(from.month), day: from.day }),
        to: t("routines.date", { month: monthName(to.month), day: to.day }),
      });
}

const STATE_WORD: Record<
  WeekState,
  | "routines.state.ok"
  | "routines.state.quiet"
  | "routines.state.failed"
  | "routines.state.missed"
  | "routines.state.running"
  | "routines.week.ran"
  | "routines.week.waiting"
  | "routines.week.next"
  | "routines.week.planned"
> = {
  ok: "routines.state.ok",
  quiet: "routines.state.quiet",
  failed: "routines.state.failed",
  missed: "routines.state.missed",
  running: "routines.state.running",
  ran: "routines.week.ran",
  waiting: "routines.week.waiting",
  next: "routines.week.next",
  planned: "routines.week.planned",
};

/** The mark at the end of a chip: a check for a run that worked, a cross for one that failed, a hand for one that waits on
 * you, three dots for one going on, a dot for what is next. Each has its own shape, so none needs its motion or colour. */
function Mark({ state }: { state: WeekState }) {
  if (state === "ok") return <CheckIcon size={13} aria-hidden="true" className="week-mark" />;
  if (state === "failed") return <XIcon size={13} aria-hidden="true" className="week-mark" />;
  if (state === "missed") return <MinusIcon size={13} aria-hidden="true" className="week-mark" />;
  if (state === "quiet") return <span aria-hidden="true" className="week-mark week-ring" />;
  if (state === "waiting") return <HandIcon size={14} aria-hidden="true" className="week-mark" />;
  if (state === "running") return <EllipsisIcon size={14} aria-hidden="true" className="week-mark" data-live="" />;
  if (state === "next") return <span aria-hidden="true" className="week-mark week-dot" />;
  return null;
}

function Chip({
  entry,
  title,
  selected,
  onSelect,
}: {
  entry: WeekEntry;
  title: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const { bot } = entry;
  return (
    <button
      type="button"
      data-week-chip={entry.taskId}
      data-state={entry.state}
      style={botTokens(bot.color)}
      aria-current={selected ? "true" : undefined}
      aria-label={`${title}, ${entry.timeText}, ${t(STATE_WORD[entry.state])}`}
      onClick={onSelect}
      className="week-chip"
    >
      <span className="week-chip-face">
        <Avatar shape={bot.shape} color={bot.color} material={bot.material} picture={bot.avatarImage} size={16} still />
      </span>
      <span className="week-chip-time tabular">{entry.time}</span>
      <Mark state={entry.state} />
    </button>
  );
}

export function RoutineWeek({
  views,
  now,
  zone,
  selectedId,
  onSelect,
  onOpen,
}: {
  views: readonly RoutineView[];
  now: number;
  zone: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Opens the week, full screen. */
  onOpen: (() => void) | null;
}) {
  const health = useRoutineHealth((state) => state.tasks);
  const dots = useMemo(
    () => Object.fromEntries(Object.entries(health).map(([id, entry]) => [id, entry.dots])),
    [health],
  );
  const week = useMemo(() => buildWeek({ views, dots, now, zone }), [views, dots, now, zone]);
  const titles = useMemo(() => new Map(views.map((view) => [view.id, view.title])), [views]);
  return (
    <section aria-labelledby="week-title" className="week-frame">
      <div className="week">
        <header className="week-head">
          <h2 id="week-title" className="font-display text-[16px] leading-6 font-semibold">
            {t("routines.week.title")}
          </h2>
          <span className="ml-auto text-[12.5px] text-muted">{weekRange(week)}</span>
          {onOpen && (
            <button type="button" onClick={onOpen} className="week-open">
              <CalendarDaysIcon size={15} aria-hidden="true" />
              {t("routines.week.see")}
            </button>
          )}
        </header>
        <ol className="week-days">
          {week.days.map((day) => {
            const label = `${weekdayName(day.weekday)} ${day.day}`;
            return (
              <li
                key={day.index}
                data-today={day.today ? "" : undefined}
                data-past={day.past ? "" : undefined}
                aria-current={day.today ? "date" : undefined}
                className="week-day"
              >
                <span className="week-day-name">{day.today ? t("routines.today") : weekdayName(day.weekday)}</span>
                <span className="week-day-num tabular">{day.day}</span>
                {/* The wide strip: a chip for each run. */}
                <span role="group" aria-label={label} className="week-chips">
                  {day.entries.map((entry) => (
                    <Chip
                      key={entry.key}
                      entry={entry}
                      title={titles.get(entry.taskId) ?? ""}
                      selected={entry.taskId === selectedId}
                      onSelect={() => onSelect(entry.taskId)}
                    />
                  ))}
                </span>
                {/* The narrow strip: a dot for each, in its bot's colour, red where one failed. */}
                <span className="week-dots" aria-hidden="true">
                  {day.entries.map((entry) => (
                    <span
                      key={entry.key}
                      className="week-dot-run"
                      data-state={entry.state}
                      style={botTokens(entry.bot.color)}
                    />
                  ))}
                </span>
                <span className="sr-only week-day-count">{t("routines.week.runs", { count: day.entries.length })}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

/** The week's place while the routines load: the same box, so the page doesn't move when they arrive. */
export function WeekSkeleton() {
  return (
    <div className="week-frame" aria-hidden="true">
      <div className="week shimmer-container">
        <header className="week-head">
          <Skeleton width={110} height={14} radius={6} />
        </header>
        <div className="week-days">
          {Array.from({ length: 7 }, (_, index) => (
            <div key={index} className="week-day">
              <Skeleton width={28} height={9} radius={4} />
              <Skeleton width="100%" height={26} radius={9} />
              <Skeleton width="100%" height={26} radius={9} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
