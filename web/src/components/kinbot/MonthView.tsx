// The month of the routines (section 54; boards `ALTZE` and the phone's), beside the week. Each day has the faces of the bots that ran or
// will run, and what became of it in a few words; the chosen day's runs are at the side, or under the calendar on a phone, and one opens
// what happened, as in the week. What happened is the gateway's own rows; what is to come is each routine's schedule, up to its end and
// after its bot's pause. A day with nothing kept says so: it isn't a day with no runs.
//
// On a computer the calendar goes by its own width, not the window's (month.css): the sidebar and the day beside it take what they take.
// Narrow days have the phone's dots, and with no room for both the day goes under the calendar.
import { clsx } from "clsx";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CalendarDaysIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloudOffIcon,
  PartyPopperIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../icons";
import { dots, getLocale, t } from "../../lib/i18n";
import { focusKeepAwake } from "../../lib/kinbot/routineChecks";
import { weekdayName, type RoutineView } from "../../lib/kinbot/routines";
import {
  dayEnd,
  dayStart,
  keptOf,
  daySum,
  monthSpan,
  weekCards,
  weekCounts,
  weekOffset,
  type WeekCard,
  type WeekDayHead,
} from "../../lib/kinbot/weekView";
import { CardButton, TriggerCard } from "./RoutineTrigger";
import { Card, Face, Legend, RunPanel, useWeekRows, usePlans, WeekLoading } from "./WeekView";

type Kept = ReturnType<typeof keptOf>;
/** How many faces a day shows, and how many runs a phone's day before "Show more". */
const FACES = 4;
const RUNS = 3;

const dateOf = ({ year, month, day }: Pick<WeekDayHead, "year" | "month" | "day">) =>
  new Date(Date.UTC(year, month, day, 12));
const words = (date: Date, style: Intl.DateTimeFormatOptions) =>
  date.toLocaleDateString(getLocale(), { timeZone: "UTC", ...style });
const upper = (text: string) => text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);

export function MonthView({
  views,
  now,
  zone,
  narrow,
  scale,
  onBack,
  onAdjust,
  onNew,
  onWeek,
}: {
  views: readonly RoutineView[];
  now: number;
  zone: string;
  narrow: boolean;
  /** "Week | Month". */
  scale: ReactNode;
  onBack: () => void;
  onAdjust: (id: string) => void;
  onNew: () => void;
  /** Opens the week, so many from this one. */
  onWeek: (offset: number) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [bot, setBot] = useState<string | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const [picked, setPicked] = useState<string | null>(null);
  const span = useMemo(() => monthSpan(now, zone, offset), [now, zone, offset]);
  const stamp = views.map(({ task }) => `${task.lastRunAt ?? ""}${task.lastRunStatus ?? ""}`).join("|");
  const { week: month, failed, retry } = useWeekRows(span.from, span.to, stamp, "month");
  const plan = usePlans(now, zone);
  const all = useMemo(
    () => (month ? weekCards({ views, rows: month.rows, span, now, zone, plan }) : []),
    [month, views, span, now, zone, plan],
  );
  const counts = weekCounts(all);
  const cards = useMemo(
    () => all.filter((card) => (!bot || card.view.bot.slug === bot) && (!onlyFailed || card.state === "failed")),
    [all, bot, onlyFailed],
  );
  const byDay = useMemo(() => span.days.map((_, day) => cards.filter((card) => card.day === day)), [span, cards]);
  const bots = useMemo(() => [...new Map(views.map((view) => [view.bot.slug, view.bot])).values()], [views]);
  const today = span.days.findIndex((day) => day.today);
  // Today's runs, or the first day's of another month; `null` when the person closed the side.
  const day = chosen === undefined ? (today === -1 ? (narrow ? 0 : null) : today) : chosen;
  const open = all.find((card) => card.key === picked) ?? null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (picked) setPicked(null);
      else onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked, onBack]);
  // Where the day goes under the calendar, the one just chosen comes into view.
  const body = useRef<HTMLDivElement>(null);
  const beside = `${chosen ?? ""} ${picked ?? ""}`;
  useEffect(() => {
    const el = body.current;
    if (beside === " " || !el || getComputedStyle(el).flexDirection !== "column") return;
    el.querySelector(":scope > .wk-panel")?.scrollIntoView({ block: "nearest" });
  }, [beside]);
  const go = (to: number) => {
    setOffset(to);
    setPicked(null);
    setChosen(undefined);
  };

  const panel = open && (
    <RunPanel
      key={open.key}
      card={open}
      cards={all}
      now={now}
      zone={zone}
      narrow={narrow}
      onClose={() => setPicked(null)}
      onAdjust={() => onAdjust(open.view.id)}
      onAvoid={() => {
        focusKeepAwake();
        onBack();
      }}
    />
  );
  if (narrow && panel) return panel;

  const name = words(span.month, { month: "long" });
  const label =
    narrow && span.month.getUTCFullYear() === new Date(now).getUTCFullYear()
      ? upper(name)
      : upper(words(span.month, { month: "long", year: "numeric" }));
  const shownIds = views.filter((view) => !bot || view.bot.slug === bot).map((view) => view.id);
  /** Whether what is kept says all that happened that day. */
  const record = (index: number) => (month ? keptOf(span.days[index]!, zone, month, shownIds) : "all");
  const sub = month
    ? dots(
        [
          (counts.ran > 0 || !counts.ahead) && t("routines.weekView.ran", { count: counts.ran }),
          counts.failed > 0 && t("routines.weekView.failed", { count: counts.failed }),
          counts.ahead > 0 && t("routines.weekView.ahead", { count: counts.ahead }),
        ].map((part) => part && part.replaceAll(" ", "\u00a0")), // a line ends between two of them, never inside one
      )
    : t(failed ? "month.error" : "month.loading");

  const empty = month !== null && views.length > 0 && !all.length && span.from >= month.oldest;
  const notice: ReactNode =
    !views.length || empty ? (
      <TriggerCard
        icon={CalendarDaysIcon}
        title={t("month.none", { month: name })}
        actions={
          <CardButton main onClick={onNew}>
            {t("routines.newRoutine")}
          </CardButton>
        }
      >
        {t("month.noneBody")}
      </TriggerCard>
    ) : failed ? (
      <TriggerCard
        icon={CloudOffIcon}
        tone="danger"
        title={t("month.error")}
        actions={
          <CardButton main onClick={retry}>
            {t("routines.weekView.retry")}
          </CardButton>
        }
      >
        {t("routines.weekView.errorBody")}
      </TriggerCard>
    ) : onlyFailed && month && !cards.length ? (
      <TriggerCard
        icon={PartyPopperIcon}
        tone="ok"
        title={t("month.noFailed")}
        actions={
          <CardButton main onClick={() => setOnlyFailed(false)}>
            {t("routines.weekView.showAll")}
          </CardButton>
        }
      >
        {t("routines.weekView.noFailedBody", { count: counts.ran })}
      </TriggerCard>
    ) : month && span.from < month.oldest ? (
      <TriggerCard
        icon={ArchiveIcon}
        title={t("month.before", {
          day: new Date(month.oldest).toLocaleDateString(getLocale(), {
            timeZone: zone,
            day: "numeric",
            month: "long",
          }),
        })}
      >
        {t("month.beforeBody")}
      </TriggerCard>
    ) : null;

  const failedToggle = (
    <button
      type="button"
      aria-pressed={onlyFailed}
      aria-label={narrow ? t("routines.weekView.onlyFailed") : undefined}
      onClick={() => setOnlyFailed(!onlyFailed)}
      className={clsx("wk-filter wk-failed", narrow && "wk-failed-phone")}
    >
      <TriangleAlertIcon size={narrow ? 19 : 15} aria-hidden="true" className="text-danger-text" />
      {!narrow && t("routines.weekView.onlyFailed")}
      {!narrow && counts.failed > 0 && <span className="wk-count tabular">{counts.failed}</span>}
    </button>
  );
  const steps = (
    <div className={clsx("flex shrink-0 items-center gap-1.5", narrow && "w-full justify-between")}>
      <button type="button" aria-label={t("month.prev")} onClick={() => go(offset - 1)} className="wk-step">
        <ChevronLeftIcon size={18} aria-hidden="true" />
      </button>
      <span aria-live="polite" className="wk-range mo-name">
        {label}
      </span>
      <button type="button" aria-label={t("month.next")} onClick={() => go(offset + 1)} className="wk-step">
        <ChevronRightIcon size={18} aria-hidden="true" />
      </button>
      {!narrow && (
        <button
          type="button"
          onClick={() => go(0)}
          disabled={offset === 0 && chosen === undefined}
          className="wk-today"
        >
          {t("routines.weekView.today")}
        </button>
      )}
    </div>
  );
  const runs = day !== null && month && (
    <DayRuns
      key={`${offset}:${day}`}
      head={span.days[day]!}
      cards={byDay[day]!}
      record={record(day)}
      trimmed={views.filter(
        (view) => (month.trimmed[view.id] ?? 0) > dayStart(span.days[day]!, zone) && (!bot || view.bot.slug === bot),
      )}
      since={(id) => month.trimmed[id]!}
      zone={zone}
      narrow={narrow}
      onPick={(card) => setPicked(card.key)}
      onClose={() => setChosen(null)}
      onWeek={() => onWeek(weekOffset(now, zone, span.days[day]!))}
    />
  );

  return (
    <div className="mo-page flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="kin-pagebar">
        <button type="button" aria-label={t("routines.weekView.back")} onClick={onBack} className="wk-back">
          <ArrowLeftIcon size={20} aria-hidden="true" />
        </button>
        <div className="kin-pagebar-copy">
          <h1>{t("month.title")}</h1>
          <p className="kin-pagebar-sub mo-sub">{sub}</p>
        </div>
        {!narrow && scale}
        {narrow ? failedToggle : steps}
      </header>
      <div ref={body} className="mo-body flex min-h-0 flex-1">
        <div className="mo-main scroll-thin flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-5">
          {narrow ? (
            <>
              {scale}
              {steps}
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label={t("routines.weekView.bots")}
                className="mo-bots flex min-w-0 flex-wrap gap-2"
              >
                <button type="button" aria-pressed={!bot} onClick={() => setBot(null)} className="wk-filter">
                  {t("routines.weekView.all")}
                </button>
                {bots.map((one) => (
                  <button
                    key={one.slug}
                    type="button"
                    aria-pressed={bot === one.slug}
                    onClick={() => setBot(bot === one.slug ? null : one.slug)}
                    className="wk-filter"
                  >
                    <Face bot={one} size={20} />
                    <span className="truncate">{one.name}</span>
                  </button>
                ))}
              </div>
              {failedToggle}
            </div>
          )}
          {!month && !failed && views.length > 0 && <WeekLoading narrow={narrow} label={t("month.loading")} />}
          {month && (
            <Grid
              span={span}
              byDay={byDay}
              day={day}
              narrow={narrow}
              record={record}
              onDay={(index) => {
                setChosen(index);
                setPicked(null);
              }}
            />
          )}
          {month && !narrow && !notice && <Legend cards={all} />}
          {narrow && runs}
          {notice && <div className="mx-auto w-full max-w-[460px] py-2">{notice}</div>}
        </div>
        {!narrow && (panel || runs)}
      </div>
    </div>
  );
}

function Grid({
  span,
  byDay,
  day,
  narrow,
  record,
  onDay,
}: {
  span: ReturnType<typeof monthSpan>;
  byDay: readonly WeekCard[][];
  day: number | null;
  narrow: boolean;
  record: (index: number) => Kept;
  onDay: (index: number) => void;
}) {
  const rows = Math.ceil((span.lead + span.days.length) / 7);
  const cells = Array.from({ length: rows * 7 }, (_, cell) => cell - span.lead);
  const outside = (index: number) =>
    new Date(Date.UTC(span.month.getUTCFullYear(), span.month.getUTCMonth(), index + 1)).getUTCDate();
  return (
    <div className={narrow ? "mo-grid mo-grid-phone" : "mo-grid"} role="group" aria-label={t("month.title")}>
      {[1, 2, 3, 4, 5, 6, 0].map((weekday) => (
        <span key={weekday} aria-hidden="true" className="mo-weekday">
          {weekdayName(weekday)}
        </span>
      ))}
      {cells.map((index) => {
        const head = span.days[index];
        if (!head)
          return (
            <span key={index} aria-hidden="true" className="mo-day mo-out tabular">
              {outside(index)}
            </span>
          );
        const cards = byDay[index]!;
        const sum = daySum(cards);
        const gap = record(index);
        const none = !cards.length && gap !== "all";
        const said = none
          ? t("month.noRecord")
          : !cards.length
            ? ""
            : sum.failed
              ? t("month.ranFailed", { count: sum.ran, failed: sum.failed })
              : sum.ahead && sum.ran
                ? t("month.of", { done: sum.ran, of: sum.ran + sum.ahead })
                : sum.ahead
                  ? t("month.planned", { count: sum.ahead })
                  : sum.ran || !sum.missed
                    ? t("month.ran", { count: sum.ran })
                    : t("month.sumMissed", { count: sum.missed });
        return (
          <button
            key={index}
            type="button"
            className="mo-day"
            aria-pressed={index === day}
            aria-current={head.today ? "date" : undefined}
            aria-label={t("month.day", {
              day: words(dateOf(head), { weekday: "long", day: "numeric", month: "long" }),
              sum: [
                said || t("month.dayEmpty"),
                ...(cards.length && gap === "some" ? [t("month.someNoRecord")] : []),
              ].join(". "),
            })}
            data-failed={sum.failed ? "" : undefined}
            data-none={none ? "" : undefined}
            onClick={() => onDay(index)}
          >
            <span className="mo-number tabular">{head.day}</span>
            <span aria-hidden="true" className="mo-dots">
              {cards.slice(0, FACES).map((card) => (
                <span key={card.key} data-state={card.state} className="wk-dot" />
              ))}
              {(none || gap === "some") && <span className="mo-dash" />}
            </span>
            {!narrow && (
              <>
                <span aria-hidden="true" className="mo-faces">
                  {cards.slice(0, FACES).map((card) => (
                    <span
                      key={card.key}
                      data-ahead={card.state === "planned" || card.state === "soon" ? "" : undefined}
                    >
                      <Face bot={card.view.bot} size={24} />
                    </span>
                  ))}
                  {cards.length > FACES && <small>{t("month.more", { count: cards.length - FACES })}</small>}
                </span>
                <span className="mo-said">
                  {said}
                  {cards.length > 0 && gap === "some" && ` · ${t("month.partRecord")}`}
                </span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The chosen day: its runs in order, at the side on a computer and under the calendar on a phone. */
function DayRuns({
  head,
  cards,
  record,
  trimmed,
  since,
  zone,
  narrow,
  onPick,
  onClose,
  onWeek,
}: {
  head: WeekDayHead;
  cards: readonly WeekCard[];
  record: Kept;
  /** The routines whose runs of this day are no longer kept, or not all of them. */
  trimmed: readonly RoutineView[];
  since: (id: string) => number;
  zone: string;
  narrow: boolean;
  onPick: (card: WeekCard) => void;
  onClose: () => void;
  onWeek: () => void;
}) {
  const [all, setAll] = useState(false);
  const shown = narrow && !all ? cards.slice(0, RUNS) : cards;
  const sum = daySum(cards);
  const day = words(dateOf(head), { weekday: "long", day: "numeric", ...(narrow ? {} : { month: "long" }) });
  const title = head.today ? t("month.today", { day }) : upper(day);
  const line = [
    ...(sum.worked ? [t("month.sumOk", { count: sum.worked })] : []),
    ...(sum.failed ? [t("month.sumFailed", { count: sum.failed })] : []),
    ...(sum.missed ? [t("month.sumMissed", { count: sum.missed })] : []),
    ...(sum.ahead ? [t("month.sumAhead", { count: sum.ahead })] : []),
  ].join(", ");
  const list = (
    <>
      {shown.map((card) => (
        <Card key={card.key} card={card} phone open={false} onOpen={() => onPick(card)} />
      ))}
      {!cards.length && (
        <p className="py-4 text-center text-[13.5px] text-muted">
          {t(record === "all" ? "month.dayEmpty" : "month.dayNoRecord")}
        </p>
      )}
      {shown.length < cards.length && (
        <button type="button" className="mo-more" onClick={() => setAll(true)}>
          {t("month.showMore", { count: cards.length - shown.length })}
        </button>
      )}
      {record === "some" &&
        trimmed.map((view) => (
          <p key={view.id} className="[overflow-wrap:anywhere] text-[12.5px] leading-[18px] text-muted">
            {since(view.id) < dayEnd(head, zone)
              ? t("month.fromHour", {
                  title: view.title,
                  time: new Date(since(view.id)).toLocaleTimeString(getLocale(), {
                    timeZone: zone,
                    hour: "numeric",
                    minute: "2-digit",
                  }),
                })
              : t("month.beforeOne", {
                  title: view.title,
                  day: new Date(since(view.id)).toLocaleDateString(getLocale(), {
                    timeZone: zone,
                    day: "numeric",
                    month: "long",
                  }),
                })}
          </p>
        ))}
    </>
  );
  if (narrow)
    return (
      <section aria-label={title} className="flex flex-col gap-2">
        <h2 className="pt-1 text-[13px] font-medium text-muted">{title}</h2>
        {list}
      </section>
    );
  return (
    <aside aria-label={title} className="wk-panel border-l border-line">
      <header className="flex items-start gap-3 px-4 pt-5 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[17px] leading-[22px] font-semibold">{title}</h2>
          {line && <p className="text-[12.5px] leading-[18px] text-muted">{line}</p>}
        </div>
        <button type="button" aria-label={t("routines.weekView.close")} onClick={onClose} className="wk-close">
          <XIcon size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-4">{list}</div>
      <footer className="shrink-0 p-4">
        <button type="button" onClick={onWeek} className="wk-adjust">
          <CalendarDaysIcon size={16} aria-hidden="true" />
          {t("month.seeWeek")}
        </button>
      </footer>
    </aside>
  );
}
