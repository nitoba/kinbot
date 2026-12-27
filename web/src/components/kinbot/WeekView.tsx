// The week of the routines, full screen (board `IeTvk`; the phone's `wDfbs`), opened by "See week" in the strip. The days are columns
// and the parts of the day rows; a card is a run that happened or one to come, and opens what happened at the side. On a phone it is one
// day at a time, and a run opens over the day. `lib/kinbot/weekView.ts` is what it shows; this draws it.
import { clsx } from "clsx";
import { useCallback, useEffect, useId, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  CloudOffIcon,
  EllipsisIcon,
  HandIcon,
  LoaderIcon,
  MailIcon,
  MinusIcon,
  MoonIcon,
  PartyPopperIcon,
  PowerIcon,
  RotateCwIcon,
  Settings2Icon,
  TriangleAlertIcon,
  WebhookIcon,
  XIcon,
  type IconComponent,
} from "../../icons";
import type { DotState } from "../../../../shared/routine-run-state.mts";
import { plainText } from "../../../../shared/plain-text.mts";
import { t } from "../../lib/i18n";
import { apiRequest } from "../../lib/api";
import { botTokens } from "../../lib/kinbot/botTokens";
import { canRun, runNow } from "../../lib/kinbot/routineActions";
import { focusKeepAwake } from "../../lib/kinbot/routineChecks";
import { usePauses } from "../../lib/kinbot/pauseStore";
import { loadRoutineEnds, useRoutineEnds } from "../../lib/kinbot/routineEnds";
import { useRoutineHealth } from "../../lib/kinbot/routineHealthStore";
import { useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import {
  clockText,
  dayText,
  nextWords,
  pastDayText,
  upperFirst,
  wall,
  weekdayName,
  type RoutineView,
} from "../../lib/kinbot/routines";
import { runKind, runWords } from "../../lib/kinbot/runLines";
import { useRunDetails } from "../../lib/kinbot/runDetails";
import {
  mainRow,
  parseWeek,
  planOf,
  PARTS,
  stateOfRow,
  weekCards,
  weekCounts,
  weekSpan,
  type CardState,
  type WeekCard,
} from "../../lib/kinbot/weekView";
import { selectThread, toast } from "../../store";
import { Avatar } from "../Avatar";
import { CardButton, TriggerCard } from "./RoutineTrigger";
import { weekRange } from "./RoutineWeek";
import { Skeleton } from "./Shimmer";

const SHOWN = 3;
const MARK: Partial<Record<CardState, IconComponent>> = {
  ok: CheckIcon,
  failed: XIcon,
  missed: MinusIcon,
  nothing: MinusIcon,
  running: EllipsisIcon,
  waiting: HandIcon,
};
const CAUSE: Record<NonNullable<WeekCard["cause"]>, IconComponent> = {
  quiet: MoonIcon,
  mail: MailIcon,
  calendar: CalendarDaysIcon,
  call: WebhookIcon,
};

type Loaded = { key: string } & ReturnType<typeof parseWeek>;
/** The week's runs, read again when one ran; `stamp` changes with that. The one on screen stays while the same week is read again. */
export function useWeekRows(from: number, to: number, stamp: string, scale: "week" | "month" = "week") {
  const key = `${from}-${to}`;
  const [found, setFound] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (round < 0 && !stamp) return;
    const stop = new AbortController();
    const query = `from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`;
    apiRequest<unknown>(`/api/routine-history/${scale}?${query}`, { signal: stop.signal, cache: "no-store" })
      .then((body) => {
        setFound({ key: `${from}-${to}`, ...parseWeek(body) });
        setFailed(null);
      })
      .catch(() => !stop.signal.aborted && setFailed(`${from}-${to}`));
    return () => stop.abort();
  }, [from, to, stamp, round, scale]);
  const week = found?.key === key ? found : null;
  return {
    week,
    failed: !week && failed === key,
    retry: () => {
      setFailed(null);
      setRound((n) => n + 1);
    },
  };
}

export function Face({
  bot,
  size,
  state,
}: {
  bot: RoutineView["bot"];
  size: number;
  state?: ComponentProps<typeof Avatar>["state"];
}) {
  return (
    <Avatar
      shape={bot.shape}
      color={bot.color}
      material={bot.material}
      picture={bot.avatarImage}
      size={size}
      {...(state ? { state } : { still: true })}
    />
  );
}
export const timeOf = (card: WeekCard) =>
  card.of ? t("routines.weekView.of", { done: card.done ?? 0, of: card.of }) : card.time;

export function Card({
  card,
  open,
  phone,
  onOpen,
}: {
  card: WeekCard;
  open: boolean;
  phone: boolean;
  onOpen: () => void;
}) {
  const { view, state } = card;
  const Mark = MARK[state];
  const Cause = card.cause ? CAUSE[card.cause] : null;
  const words = t(`routines.weekView.state.${state}`);
  return (
    <button
      type="button"
      data-week-card={view.id}
      data-state={state}
      data-cause={card.cause ?? undefined}
      data-part={card.part}
      aria-pressed={open}
      aria-label={`${view.title}, ${timeOf(card)}, ${words}`}
      style={botTokens(view.bot.color)}
      onClick={onOpen}
      className={phone ? "wk-card wk-card-phone" : "wk-card"}
    >
      {phone ? (
        <>
          <Face bot={view.bot} size={36} />
          <span className="min-w-0 flex-1">
            <span className="wk-card-title block truncate text-[14.5px] leading-5 font-semibold">{view.title}</span>
            <span className="wk-card-note block truncate text-[12.5px] leading-[18px]">
              {card.part === "all" ? view.when : words}
            </span>
          </span>
          <span className="wk-card-time tabular text-[13.5px] font-semibold">{timeOf(card)}</span>
          {Mark && <Mark size={15} aria-hidden="true" className="wk-mark" />}
        </>
      ) : (
        <>
          <span className="wk-card-head flex min-w-0 items-center gap-1.5">
            <span className="wk-card-face shrink-0">
              <Face bot={view.bot} size={16} />
            </span>
            <span className="wk-card-time tabular min-w-0 flex-1 truncate text-[12.5px] font-semibold">
              {timeOf(card)}
            </span>
            {Cause && <Cause size={12} aria-hidden="true" className="wk-cause" />}
            {Mark && <Mark size={13} aria-hidden="true" className="wk-mark" />}
          </span>
          <span className="wk-card-title line-clamp-2 text-[12.5px] leading-4">{view.title}</span>
        </>
      )}
    </button>
  );
}

/** One day's runs in one part of it; past three, the rest behind "5 more". */
function Cell({
  cards,
  picked,
  onPick,
}: {
  cards: WeekCard[];
  picked: string | null;
  onPick: (card: WeekCard) => void;
}) {
  const [open, setOpen] = useState(false);
  const many = cards.length > SHOWN;
  const shown = many && !open ? cards.slice(0, SHOWN - 1) : cards;
  return (
    <>
      {shown.map((card) => (
        <Card key={card.key} card={card} phone={false} open={card.key === picked} onOpen={() => onPick(card)} />
      ))}
      {many && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="wk-more">
          {open ? t("routines.weekView.less") : t("routines.weekView.more", { count: cards.length - shown.length })}
        </button>
      )}
    </>
  );
}

/** What each routine has still to come, with its end and its bot's pause counted. */
export function usePlans(now: number, zone: string) {
  const ends = useRoutineEnds((s) => s.ends);
  const pauses = usePauses((s) => s.bots);
  useEffect(() => void loadRoutineEnds(), []);
  return useCallback(
    (view: RoutineView) => planOf(view, { now, zone, end: ends[view.id], pause: pauses[view.bot.slug] }),
    [now, zone, ends, pauses],
  );
}

export function WeekView({
  views,
  now,
  zone,
  narrow,
  onBack,
  onAdjust,
  onNew,
  scale,
  start = 0,
}: {
  /** "Week | Month", which this page and the month's share. */
  scale: ReactNode;
  /** The week it opens on, 0 for this one. */
  start?: number;
  views: readonly RoutineView[];
  now: number;
  zone: string;
  narrow: boolean;
  onBack: () => void;
  /** Opens a routine in the editor. */
  onAdjust: (id: string) => void;
  onNew: () => void;
}) {
  const [offset, setOffset] = useState(start);
  const [bot, setBot] = useState<string | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [chosenDay, setChosenDay] = useState<number | null>(null);
  const span = useMemo(() => weekSpan(now, zone, offset), [now, zone, offset]);
  const stamp = views.map(({ task }) => `${task.lastRunAt ?? ""}${task.lastRunStatus ?? ""}`).join("|");
  const { week, failed, retry } = useWeekRows(span.from, span.to, stamp);
  const plan = usePlans(now, zone);
  const all = useMemo(
    () => (week ? weekCards({ views, rows: week.rows, span, now, zone, plan }) : []),
    [week, views, span, now, zone, plan],
  );
  const counts = weekCounts(all);
  const cards = all.filter((card) => (!bot || card.view.bot.slug === bot) && (!onlyFailed || card.state === "failed"));
  const open = all.find((card) => card.key === picked) ?? null;
  const bots = useMemo(() => [...new Map(views.map((view) => [view.bot.slug, view.bot])).values()], [views]);
  const today = span.days.findIndex((day) => day.today);
  const day = chosenDay ?? (today === -1 ? 0 : today);

  const close = () => setPicked(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (picked) setPicked(null);
      else onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked, onBack]);
  const go = (to: number) => {
    setOffset(to);
    setPicked(null);
    setChosenDay(null);
  };

  const sub = week
    ? [
        t("routines.weekView.ran", { count: counts.ran }),
        ...(counts.failed ? [t("routines.weekView.failed", { count: counts.failed })] : []),
        ...(counts.ahead && !narrow ? [t("routines.weekView.ahead", { count: counts.ahead })] : []),
      ].join(" · ")
    : t(failed ? "routines.weekView.error" : "routines.weekView.loading");
  const range = weekRange({ from: span.days[0]!, to: span.days[6]! });
  const panel = open && (
    <RunPanel
      key={open.key}
      card={open}
      cards={all}
      now={now}
      zone={zone}
      narrow={narrow}
      onClose={close}
      onAdjust={() => onAdjust(open.view.id)}
      onAvoid={() => {
        focusKeepAwake();
        onBack();
      }}
    />
  );
  if (narrow && panel) return panel;

  // What there is to say in place of the week, or over it.
  const nothingKept = week && !all.some((card) => card.rows.length) && span.to <= week.oldest;
  const notice: ReactNode = !views.length ? (
    <TriggerCard
      icon={CalendarDaysIcon}
      title={t("routines.weekView.empty")}
      actions={
        <CardButton main onClick={onNew}>
          {t("routines.newRoutine")}
        </CardButton>
      }
    >
      {t("routines.weekView.emptyBody")}
    </TriggerCard>
  ) : failed ? (
    <TriggerCard
      icon={CloudOffIcon}
      tone="danger"
      title={t("routines.weekView.error")}
      actions={
        <CardButton main onClick={retry}>
          {t("routines.weekView.retry")}
        </CardButton>
      }
    >
      {t("routines.weekView.errorBody")}
    </TriggerCard>
  ) : nothingKept ? (
    <TriggerCard
      icon={ArchiveIcon}
      title={t("routines.weekView.noHistory")}
      actions={
        <CardButton main onClick={() => go(0)}>
          {t("routines.weekView.toToday")}
        </CardButton>
      }
    >
      {t("routines.weekView.noHistoryBody")}
    </TriggerCard>
  ) : onlyFailed && week && !cards.length ? (
    <TriggerCard
      icon={PartyPopperIcon}
      tone="ok"
      title={t("routines.weekView.noFailed")}
      actions={
        <CardButton main onClick={() => setOnlyFailed(false)}>
          {t("routines.weekView.showAll")}
        </CardButton>
      }
    >
      {t("routines.weekView.noFailedBody", { count: counts.ran })}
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
    <div className="flex shrink-0 items-center gap-1.5 max-md:w-full max-md:shrink max-md:flex-wrap max-md:justify-center">
      <button type="button" aria-label={t("routines.weekView.prev")} onClick={() => go(offset - 1)} className="wk-step">
        <ChevronLeftIcon size={18} aria-hidden="true" />
      </button>
      <span aria-live="polite" className="wk-range tabular">
        {range}
      </span>
      <button type="button" aria-label={t("routines.weekView.next")} onClick={() => go(offset + 1)} className="wk-step">
        <ChevronRightIcon size={18} aria-hidden="true" />
      </button>
      {(!narrow || offset !== 0) && (
        <button type="button" onClick={() => go(0)} disabled={offset === 0} className="wk-today">
          {t("routines.weekView.today")}
        </button>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="kin-pagebar">
        <button type="button" aria-label={t("routines.weekView.back")} onClick={onBack} className="wk-back">
          <ArrowLeftIcon size={20} aria-hidden="true" />
        </button>
        <div className="kin-pagebar-copy">
          <h1>{t("routines.weekView.title")}</h1>
          <p className="kin-pagebar-sub">{sub}</p>
        </div>
        {!narrow && scale}
        {narrow ? failedToggle : steps}
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="scroll-thin flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-5">
          {narrow ? (
            <>
              {scale}
              <div className="flex justify-center">{steps}</div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label={t("routines.weekView.bots")}
                className="flex min-w-0 flex-1 flex-wrap gap-2"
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
                    {one.name}
                  </button>
                ))}
              </div>
              {failedToggle}
            </div>
          )}
          {notice && <div className="mx-auto w-full max-w-[460px] py-2">{notice}</div>}
          {!week && !failed && views.length > 0 && <WeekLoading narrow={narrow} />}
          {week &&
            !nothingKept &&
            !(onlyFailed && !cards.length) &&
            views.length > 0 &&
            (narrow ? (
              <PhoneDay
                span={span}
                cards={cards}
                day={day}
                picked={picked}
                onDay={setChosenDay}
                onPick={(card) => setPicked(card.key)}
              />
            ) : (
              <Grid
                span={span}
                cards={cards}
                picked={picked}
                onPick={(card) => setPicked(card.key === picked ? null : card.key)}
              />
            ))}
          {week && !narrow && !notice && <Legend cards={all} />}
        </div>
        {!narrow && panel}
      </div>
    </div>
  );
}

type Span = ReturnType<typeof weekSpan>;
const dayName = (day: Span["days"][number]) => (day.today ? t("routines.todayLower") : weekdayName(day.weekday));

function Grid({
  span,
  cards,
  picked,
  onPick,
}: {
  span: Span;
  cards: readonly WeekCard[];
  picked: string | null;
  onPick: (card: WeekCard) => void;
}) {
  const id = useId();
  const parts = PARTS.filter((part) => cards.some((card) => card.part === part));
  return (
    <div className="wk-frame">
      <table className="wk-grid">
        <thead>
          <tr>
            <td />
            {span.days.map((day, index) => (
              <th key={index} id={`${id}-d${index}`} scope="col" aria-current={day.today ? "date" : undefined}>
                <span className="wk-day" data-today={day.today ? "" : undefined} data-past={day.past ? "" : undefined}>
                  <span className="text-[12.5px] leading-4 font-normal">{dayName(day)}</span>
                  <span className="tabular text-[19px] leading-6 font-semibold">{day.day}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {parts.map((part) => (
            <tr key={part}>
              <th id={`${id}-${part}`} scope="row" className="wk-part">
                {t(`routines.weekView.part.${part}`)}
              </th>
              {span.days.map((_, index) => (
                <td key={index} headers={`${id}-d${index} ${id}-${part}`}>
                  <div className="wk-cell flex flex-col gap-1.5">
                    <Cell
                      cards={cards.filter((card) => card.part === part && card.day === index)}
                      picked={picked}
                      onPick={onPick}
                    />
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One day at a time: the seven days with a dot for each run, and the chosen day's runs by the part of the day. */
function PhoneDay({
  span,
  cards,
  day,
  picked,
  onDay,
  onPick,
}: {
  span: Span;
  cards: readonly WeekCard[];
  day: number;
  picked: string | null;
  onDay: (day: number) => void;
  onPick: (card: WeekCard) => void;
}) {
  const own = cards.filter((card) => card.day === day);
  const parts = PARTS.filter((part) => own.some((card) => card.part === part));
  return (
    <>
      <div role="group" aria-label={t("routines.weekView.title")} className="wk-days-phone">
        <div className="grid grid-cols-7 gap-1">
          {span.days.map((head, index) => {
            const dots = cards.filter((card) => card.day === index);
            return (
              <button
                key={index}
                type="button"
                aria-pressed={index === day}
                aria-current={head.today ? "date" : undefined}
                aria-label={`${dayName(head)} ${head.day}, ${t("routines.week.runs", { count: dots.length })}`}
                onClick={() => onDay(index)}
                className="wk-day wk-day-phone"
              >
                <span className="text-[12px] leading-4">
                  {head.today ? (
                    <>
                      <span className="wk-day-word">{dayName(head)}</span>
                      <span className="wk-day-short">{weekdayName(head.weekday)}</span>
                    </>
                  ) : (
                    dayName(head)
                  )}
                </span>
                <span className="tabular text-[19px] leading-6 font-semibold">{head.day}</span>
                <span aria-hidden="true" className="flex h-1.5 justify-center gap-[3px]">
                  {dots.slice(0, 5).map((card) => (
                    <span key={card.key} data-state={card.state} className="wk-dot" />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {parts.map((part) => (
        <section key={part} aria-label={t(`routines.weekView.part.${part}`)} className="flex flex-col gap-2">
          <h2 className="pt-1 text-[13px] font-medium text-muted">{t(`routines.weekView.part.${part}`)}</h2>
          {own
            .filter((card) => card.part === part)
            .map((card) => (
              <Card key={card.key} card={card} phone open={card.key === picked} onOpen={() => onPick(card)} />
            ))}
        </section>
      ))}
      {!own.length && <p className="py-6 text-center text-[13.5px] text-muted">{t("routines.weekView.dayEmpty")}</p>}
    </>
  );
}

export function Legend({ cards }: { cards: readonly WeekCard[] }) {
  const has = (state: CardState) => cards.some((card) => card.state === state);
  const by = (cause: WeekCard["cause"]) => cards.some((card) => card.cause === cause);
  const entries: [boolean, IconComponent, string, string][] = [
    [has("ok"), CheckIcon, t("routines.weekView.state.ok"), "text-success-text"],
    [has("failed"), XIcon, t("routines.weekView.state.failed"), "text-danger-text"],
    [has("missed"), MinusIcon, t("routines.weekView.state.missed"), "text-warn-text"],
    [has("nothing"), MinusIcon, t("routines.weekView.state.nothing"), ""],
    [by("quiet"), MoonIcon, t("routines.weekView.legend.quiet"), ""],
    [by("mail") || by("calendar"), MailIcon, t("routines.weekView.legend.app"), ""],
    [by("call"), WebhookIcon, t("routines.weekView.legend.call"), ""],
  ];
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1.5 px-1 text-[12.5px] text-muted">
      {entries
        .filter(([shown]) => shown)
        .map(([, Icon, words, tone]) => (
          <li key={words} className="flex items-center gap-2">
            <Icon size={13} aria-hidden="true" className={tone} />
            {words}
          </li>
        ))}
    </ul>
  );
}

export function WeekLoading({ narrow, label = t("routines.weekView.loading") }: { narrow: boolean; label?: string }) {
  return (
    <div role="status" aria-label={label} className="wk-frame shimmer-container p-4">
      <p className="flex items-center gap-2.5 pb-4 text-[14px] font-medium">
        <LoaderIcon size={17} aria-hidden="true" className="trigger-spin" />
        {label}
      </p>
      <div className={clsx("grid gap-2", narrow ? "grid-cols-1" : "grid-cols-7")}>
        {Array.from({ length: narrow ? 5 : 21 }, (_, index) => (
          <Skeleton key={index} width="100%" height={48} radius={12} />
        ))}
      </div>
    </div>
  );
}

// ---- What happened in one of them ----

const TONE: Partial<Record<CardState, "ok" | "failed" | "warn">> = {
  ok: "ok",
  failed: "failed",
  missed: "warn",
  waiting: "warn",
};
const RESULT_ICON: Record<CardState, IconComponent> = {
  ok: CircleCheckIcon,
  failed: CircleXIcon,
  missed: PowerIcon,
  nothing: MinusIcon,
  running: EllipsisIcon,
  waiting: HandIcon,
  soon: MoonIcon,
  planned: ClockIcon,
  other: MinusIcon,
};

/** The dots of a routine's last runs, in the week's words. */
const BEFORE: Partial<Record<DotState, CardState>> = {
  ok: "ok",
  quiet: "ok",
  duplicated: "ok",
  failed: "failed",
  missed: "missed",
};

export function RunPanel({
  card,
  cards,
  now,
  zone,
  narrow,
  onClose,
  onAdjust,
  onAvoid,
}: {
  card: WeekCard;
  cards: readonly WeekCard[];
  now: number;
  zone: string;
  narrow: boolean;
  onClose: () => void;
  onAdjust: () => void;
  onAvoid: () => void;
}) {
  const { view } = card;
  const [chosen, setChosen] = useState<string | null>(null);
  const row = card.rows.find((one) => one.id === chosen) ?? mainRow(card);
  const state = row ? stateOfRow(row) : card.state;
  const kind = row ? runKind(row) : null;
  const details = useRunDetails(row?.threadId ?? null, row?.runId ?? null);
  const triggers = useRoutineTriggers((s) => s.views);
  const [starting, setStarting] = useState(false);
  const clock = (iso: string) => {
    const w = wall(Date.parse(iso), zone);
    return clockText(`${w.hour}:${w.minute}`);
  };
  const run = () => {
    setStarting(true);
    void runNow(view.task)
      .then(() => toast(t("routines.toast.started", { title: view.title })))
      .catch((error: unknown) =>
        toast(error instanceof Error ? error.message : t("routines.err.run", { title: view.title })),
      )
      .finally(() => setStarting(false));
  };
  const runnable =
    canRun(view.task, triggers) && view.enabled && !view.task.blockedByPolicy && view.status !== "running";

  const at = row?.at ?? new Date(card.at).toISOString();
  const day = card.at > now || !row ? dayText(card.at, zone) : pastDayText(at, now, zone);
  const from = details?.startedAt ?? at;
  const ended = details?.endedAt;
  const when = !row
    ? card.part === "all"
      ? upperFirst(view.when)
      : t("routines.weekView.at", { day, at: card.state === "soon" ? clock(at) : card.time })
    : ended && clock(ended) !== clock(from)
      ? t("routines.weekView.from", { day, from: clock(from), to: clock(ended) })
      : t("routines.weekView.at", { day, at: clock(from) });

  const words = row ? runWords(row, zone) : null;
  const title =
    kind === "quiet"
      ? t("routines.weekView.quietRun")
      : {
          ok: t("routines.weekView.done"),
          failed: t("routines.weekView.notDone"),
          missed: t("routines.weekView.notRun"),
          nothing: t("routines.weekView.nothing"),
          running: t("routines.weekView.running"),
          waiting: t("routines.weekView.waiting"),
          soon: upperFirst(card.time),
          planned: t("routines.weekView.scheduled"),
          other: t("routines.weekView.stopped"),
        }[state];
  // The last run's reason is the page's own; an older one's is what it wrote before it stopped.
  const reason =
    view.status === "failed" && cards.findLast((one) => one.view === view && one.rows.length) === card
      ? view.reason
      : null;
  const text =
    state === "failed"
      ? details?.text || reason || t("routines.weekView.failedBody")
      : kind === "quiet"
        ? t("routines.weekView.quietRunBody")
        : state === "ok"
          ? details?.text || (details === undefined ? "" : t("routines.weekView.noWords"))
          : (words?.note ?? (row ? "" : view.when));

  // The runs before this one, of any week: the dots the list shows.
  const dots = useRoutineHealth((store) => store.tasks[view.id]?.dots);
  const before = (dots ?? [])
    .filter((dot) => Date.parse(dot.at) < Date.parse(at) - 1_000 && BEFORE[dot.state])
    .slice(-3)
    .toReversed();
  const steps = details?.steps ?? [];
  const shown = steps.slice(0, 8);
  const nextAt = view.enabled ? view.nextAt : null;
  return (
    <aside
      aria-label={view.title}
      style={botTokens(view.bot.color)}
      className={clsx("wk-panel", narrow ? "wk-panel-phone" : "border-l border-line")}
    >
      <header className="flex items-center gap-3.5 px-4 pt-5 pb-4">
        {narrow && (
          <button type="button" aria-label={t("words.back")} onClick={onClose} className="wk-close -ml-2">
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        <Face
          bot={view.bot}
          size={narrow ? 40 : 48}
          state={state === "failed" ? "failed" : state === "running" ? "working" : "idle"}
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-display line-clamp-2 text-[17px] leading-[22px] font-semibold">{view.title}</h2>
          <p className="text-[12.5px] leading-[18px] text-muted">{when}</p>
        </div>
        {!narrow && (
          <button type="button" aria-label={t("routines.weekView.close")} onClick={onClose} className="wk-close">
            <XIcon size={17} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-4">
        <section data-tone={TONE[state]} className="wk-result">
          <ResultTitle icon={RESULT_ICON[state]} title={title} />
          {details === undefined && row?.runId ? (
            <Skeleton width="80%" height={14} radius={6} />
          ) : (
            text && (
              <div className="wk-result-text whitespace-pre-wrap text-[13.5px] leading-[20px]">{plainText(text)}</div>
            )
          )}
          <div className="flex flex-wrap gap-2">
            {runnable && (
              <button
                type="button"
                onClick={run}
                disabled={starting}
                className="wk-again"
                data-main={TONE[state] ? "" : undefined}
              >
                <RotateCwIcon size={15} aria-hidden="true" className={starting ? "trigger-spin" : undefined} />
                {t(!row || state === "missed" ? "routines.weekView.runNow" : "routines.weekView.again")}
              </button>
            )}
            {row?.threadId && (
              <CardButton onClick={() => selectThread(view.bot, row.threadId!)}>
                {t("routines.weekView.openChat")}
              </CardButton>
            )}
            {state === "missed" && row?.meta?.why && ["off", "asleep"].includes(row.meta.why.kind) && (
              <CardButton onClick={onAvoid}>{t("routines.weekView.avoid")}</CardButton>
            )}
          </div>
        </section>
        {card.rows.length > 1 && (
          <PanelList title={t("routines.weekView.dayRuns")}>
            {card.rows.map((one) => (
              <li key={one.id}>
                <button
                  type="button"
                  aria-pressed={one.id === row?.id}
                  onClick={() => setChosen(one.id)}
                  className="wk-line wk-line-button"
                >
                  <LineMark state={stateOfRow(one)} />
                  <span className="min-w-0 flex-1 truncate">{runWords(one, zone).title}</span>
                  <span className="tabular shrink-0 text-muted">{clock(one.at)}</span>
                </button>
              </li>
            ))}
          </PanelList>
        )}
        {shown.length > 0 && (
          <PanelList title={t("routines.weekView.steps")}>
            {shown.map((step) => (
              <li key={step.id} className="wk-line">
                <LineMark state={step.failed ? "failed" : "ok"} />
                <span className="min-w-0 flex-1">{step.title}</span>
                {step.at && <span className="tabular shrink-0 text-muted">{clock(step.at)}</span>}
              </li>
            ))}
            {steps.length > shown.length && (
              <li className="text-[12.5px] text-muted">
                {t("routines.weekView.stepsMore", { count: steps.length - shown.length })}
              </li>
            )}
          </PanelList>
        )}
        {before.length > 0 && row && card.part !== "all" && (
          <section className="wk-before">
            <PanelList title={t("routines.weekView.times7")}>
              {before.map((one) => (
                <li key={one.id} className="wk-line">
                  <LineMark state={BEFORE[one.state]!} />
                  <span className="min-w-0 flex-1 truncate">{pastDayText(one.at, now, zone)}</span>
                  <span className="shrink-0 text-muted">{t(`routines.weekView.state.${BEFORE[one.state]!}`)}</span>
                </li>
              ))}
            </PanelList>
          </section>
        )}
        {nextAt && Date.parse(nextAt) > now && row && (
          <p className="flex items-center gap-2.5 text-[13px] text-muted">
            <ClockIcon size={16} aria-hidden="true" className="shrink-0" />
            {t("routines.weekView.nextRun", { when: nextWords(nextAt, now, zone) })}
          </p>
        )}
      </div>
      <footer className="shrink-0 p-4">
        <button type="button" onClick={onAdjust} className="wk-adjust">
          <Settings2Icon size={16} aria-hidden="true" />
          {t("routines.weekView.adjust")}
        </button>
      </footer>
    </aside>
  );
}

function ResultTitle({ icon: Icon, title }: { icon: IconComponent; title: string }) {
  return (
    <h3 className="wk-result-title flex items-center gap-2.5 text-[15px] leading-5 font-semibold">
      <Icon size={19} aria-hidden="true" className="shrink-0" />
      {title}
    </h3>
  );
}
function LineMark({ state }: { state: CardState }) {
  const Mark = MARK[state] ?? MinusIcon;
  return (
    <>
      <Mark size={14} aria-hidden="true" data-state={state} className="wk-line-mark shrink-0" />
      <span className="sr-only">{t(`routines.weekView.state.${state}`)}</span>
    </>
  );
}
function PanelList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="text-[12.5px] font-medium text-muted">{title}</h3>
      <ol className="flex flex-col gap-2.5 text-[13.5px] leading-5">{children}</ol>
    </div>
  );
}
