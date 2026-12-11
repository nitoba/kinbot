// "Today" on Home (board "28 · Home"): the day's routines on a line, in the order they run: done, failed, now, next.
// A wide page draws the line across; a phone draws it down. Each routine is a real one (`todaysRoutines`): nothing here
// is invented, and a day with none is a short invitation, not an empty line.
import { ScrollStrip } from "./ScrollStrip";
import {
  CalendarClockIcon,
  CheckIcon,
  ClockIcon,
  HandIcon,
  RotateCwIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { type HomeModel, type HomeRoutine, isBehind, type RoutineStatus } from "../../lib/kinbot/home";
import { NEW_ROUTINE, openRoutines } from "../../store";
import { botName, Panel, SeeAll } from "./HomeParts";
import { ZoneHint } from "./ZoneHint";

const STATUS_ICON: Record<RoutineStatus, IconComponent> = {
  done: CheckIcon,
  failed: XIcon,
  cancelled: XIcon,
  missed: XIcon,
  running: RotateCwIcon,
  waiting: HandIcon,
  started: ClockIcon,
  next: ClockIcon,
  later: ClockIcon,
};

function Dot({ status }: { status: RoutineStatus }) {
  const Icon = STATUS_ICON[status];
  return (
    <span role="img" aria-label={t(`home.today.status.${status}`)} className="home-tl-dot" data-status={status}>
      <Icon size={15} />
    </span>
  );
}

function Line({ row }: { row: HomeRoutine }) {
  return (
    <>
      {botName(row.bot)} ·{" "}
      <span className="home-tl-status" data-status={row.status}>
        {row.status === "next" && row.until ? t("home.today.in", { time: row.until }) : t(`home.today.${row.status}`)}
      </span>
    </>
  );
}

/** The marker between what is behind and what is ahead. */
function Now() {
  return (
    <li className="home-tl-now" data-now="">
      <span className="home-tl-now-pill">{t("home.today.now")}</span>
      <span aria-hidden="true" className="home-tl-now-tick" />
    </li>
  );
}

export function TodayPanel({ routines, narrow }: { routines: HomeModel["routines"]; narrow: boolean }) {
  const { rows } = routines;
  const behind = rows.filter((row) => isBehind(row.status)).length;
  const hint = routines.zoneNote ? <ZoneHint note={t("home.today.zone", { zone: routines.zoneNote })} /> : null;
  return (
    <Panel
      title={routines.title}
      aside={
        <>
          {hint}
          <SeeAll label={t("home.seeRoutines")} onClick={() => openRoutines()} />
        </>
      }
      className="home-today"
      data-home-today=""
    >
      {rows.length === 0 ? (
        <div className="home-today-empty">
          <span aria-hidden="true" className="home-row-tile kf-tile" data-tint="success">
            <CalendarClockIcon size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14.5px] font-medium">{t("home.today.emptyTitle")}</span>
            <span className="block text-[12.5px] text-muted">{t("home.today.emptyText")}</span>
          </span>
          <button type="button" onClick={() => openRoutines(NEW_ROUTINE)} className="home-row-action">
            {t("home.today.create")}
          </button>
        </div>
      ) : (
        <Timeline narrow={narrow}>
          {rows.map((row, index) => (
            <TimelineEntry key={row.id} row={row} before={index === behind ? <Now /> : null} />
          ))}
          {behind === rows.length && <Now />}
        </Timeline>
      )}
    </Panel>
  );
}

/** A phone stacks the day; anything wider lays it on a line that scrolls sideways. */
function Timeline({ narrow, children }: { narrow: boolean; children: React.ReactNode }) {
  return narrow ? (
    <ol className="home-tl home-tl-narrow">{children}</ol>
  ) : (
    <ScrollStrip role="list" className="home-tl">
      {children}
    </ScrollStrip>
  );
}

function TimelineEntry({ row, before }: { row: HomeRoutine; before: React.ReactNode }) {
  return (
    <>
      {before}
      <li style={botTokens(row.bot.color)} data-routine={row.status}>
        <button
          type="button"
          onClick={() => openRoutines(row.id)}
          aria-label={t("home.today.open", { title: row.title, status: t(`home.today.status.${row.status}`) })}
          className="home-tl-item"
        >
          <span className="home-tl-top">
            <Dot status={row.status} />
            <span className="home-tl-time tabular">{row.time}</span>
            <span aria-hidden="true" className="home-tl-line" />
          </span>
          <span className="home-tl-title" title={row.title}>
            {row.title}
          </span>
          <span className="home-tl-sub">
            <Line row={row} />
          </span>
        </button>
      </li>
    </>
  );
}
