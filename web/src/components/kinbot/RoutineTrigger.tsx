// "Something happens" in the routine's editor ("49 · Gatilhos" in docs/design): what starts the routine besides the clock. A choice of
// what to wait for, then what that one needs: the conversation and how long it has to be quiet, with how much is left now; or the
// address another program calls. Where the routine answers is here too, since only these can answer in a room.
import { clsx } from "clsx";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import {
  CircleCheckIcon,
  HashIcon,
  HourglassIcon,
  LockIcon,
  LogOutIcon,
  MessageSquareIcon,
  MoonIcon,
  PlugIcon,
  TriangleAlertIcon,
  WebhookIcon,
  type IconComponent,
} from "../../icons";
import {
  QUIET_MINUTES,
  RUNS_PER_DAY,
  RUNS_PER_HOUR,
  type QuietState,
  type TriggerAnswer,
  type TriggerProblem,
  type TriggerRoom,
  type TriggerView,
} from "../../../../shared/routine-triggers.mts";
import { t } from "../../lib/i18n";
import { rovingKeys } from "../../lib/kinbot/roving";
import { triggerOf, type DraftErrors, type EventKind, type RoutineDraft } from "../../lib/kinbot/routineDraft";
import { lookTrigger, roomsOf, useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { hourText, lengthText, soonText } from "../../lib/kinbot/triggerWords";
import type { Bot } from "../../lib/types";
import { Pill } from "../ui";
import { Select } from "./Select";

const EVENTS: { id: EventKind; icon: IconComponent }[] = [
  { id: "quiet", icon: MoonIcon },
  { id: "app", icon: PlugIcon },
  { id: "webhook", icon: WebhookIcon },
];
const MIN = 60_000;
/** How often a trigger that isn't saved is looked at again while the form is open. */
const LOOK_MS = 20_000;

/** One choice of a short list: its icon on a tile, what it is and a line about it, and the round mark at the end. */
export function ChoiceCard({
  icon: Icon,
  title,
  detail,
  checked,
  onPick,
  tabIndex,
  onKeyDown,
}: {
  icon: IconComponent;
  title: string;
  detail: string;
  checked: boolean;
  onPick: () => void;
  tabIndex: number;
  onKeyDown?: ReturnType<typeof rovingKeys>;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={tabIndex}
      onClick={onPick}
      onKeyDown={onKeyDown}
      className="trigger-choice"
    >
      <span aria-hidden="true" className="trigger-choice-tile">
        <Icon size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px] leading-5 font-semibold">{title}</span>
        <span className="block text-[12.5px] leading-[18px] text-muted">{detail}</span>
      </span>
      <span aria-hidden="true" className="trigger-radio" />
    </button>
  );
}

/** What a trigger says of itself: what happened and what to do about it. */
export function TriggerCard({
  icon: Icon,
  tone = "plain",
  title,
  children,
  actions,
}: {
  icon: IconComponent;
  tone?: "plain" | "ok" | "warn" | "danger";
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} data-tone={tone} className="trigger-card">
      <span aria-hidden="true" className="trigger-card-tile">
        <Icon size={19} />
      </span>
      <p className="font-display text-[15px] leading-5 font-semibold">{title}</p>
      {children && <div className="text-[13px] leading-[19px] text-muted">{children}</div>}
      {actions && <div className="mt-1 flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
export function CardButton({
  onClick,
  children,
  main = false,
  disabled,
}: {
  onClick: () => void;
  children: ReactNode;
  main?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pill
      onClick={onClick}
      disabled={disabled}
      className={clsx("trigger-card-button h-9", main && "trigger-card-main")}
    >
      {children}
    </Pill>
  );
}

/** How the trigger in the form stands: what the gateway keeps of the saved one, else what it sees now. */
export function useTriggerLook(
  draft: RoutineDraft,
  now: number,
): Pick<TriggerView, "quiet" | "problem" | "place"> | null {
  const saved = useRoutineTriggers((s) => (draft.taskId ? s.views[draft.taskId] : undefined));
  const found = triggerOf(draft);
  // An app is looked at by its own part of the form (RoutineApp.tsx).
  const trigger = found?.kind === "quiet" ? found : null;
  const key = trigger ? JSON.stringify([draft.botSlug, trigger]) : "";
  const same = !!saved && JSON.stringify([draft.botSlug, saved.trigger]) === key;
  const [seen, setSeen] = useState<{ key: string; view: TriggerView } | null>(null);
  const round = Math.floor(now / LOOK_MS);
  useEffect(() => {
    if (!key || same || !Number.isFinite(round)) return;
    const stop = new AbortController();
    const [bot, wanted] = JSON.parse(key) as [string, TriggerView["trigger"]];
    // Not at every digit typed.
    const timer = setTimeout(() => {
      lookTrigger(bot, wanted, stop.signal)
        .then((view) => setSeen({ key, view }))
        .catch(() => {});
    }, 250);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [key, same, round]);
  return same ? saved : seen?.key === key ? seen.view : null;
}

/** What to wait for. */
export function EventChoice({ value, onChange }: { value: EventKind; onChange: (event: EventKind) => void }) {
  return (
    <div role="radiogroup" aria-label={t("routines.event.label")} className="flex flex-col gap-2">
      {EVENTS.map(({ id, icon }, index) => (
        <ChoiceCard
          key={id}
          icon={icon}
          title={t(`routines.event.${id}.title`)}
          detail={t(`routines.event.${id}.detail`)}
          checked={value === id}
          tabIndex={value === id ? 0 : -1}
          onPick={() => onChange(id)}
          onKeyDown={rovingKeys(index, EVENTS.length, (next) => onChange(EVENTS[next]!.id))}
        />
      ))}
    </div>
  );
}

const CHAT = "chat";
const roomLabel = (room: TriggerRoom) => (
  <span className="flex min-w-0 items-center gap-2.5">
    <HashIcon size={16} aria-hidden="true" className="shrink-0 text-muted" />
    <span className="min-w-0 truncate">{room.name}</span>
    <span className="shrink-0 text-[12.5px] text-muted">
      {room.people > 1 ? t("routines.quiet.roomPeople", { count: room.people }) : t("routines.quiet.room")}
    </span>
  </span>
);
const chatLabel = (words: string) => (
  <span className="flex min-w-0 items-center gap-2.5">
    <MessageSquareIcon size={16} aria-hidden="true" className="shrink-0 text-muted" />
    <span className="min-w-0 truncate">{words}</span>
  </span>
);

/** The rooms the bot is in; null until they were read. */
export function useTriggerRooms(bot: string, on: boolean): TriggerRoom[] | null {
  const [found, setFound] = useState<{ bot: string; rooms: TriggerRoom[] } | null>(null);
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    roomsOf(bot, stop.signal)
      .then((rooms) => setFound({ bot, rooms }))
      .catch(() => {});
    return () => stop.abort();
  }, [bot, on]);
  return found?.bot === bot ? found.rooms : null;
}

export function QuietFields({
  draft,
  set,
  errors,
  bot,
  rooms,
  place,
  field,
  picker,
}: {
  draft: RoutineDraft;
  set: (patch: Partial<RoutineDraft>) => void;
  errors: DraftErrors;
  bot: Bot;
  rooms: TriggerRoom[] | null;
  /** The watched room's name, for one that isn't in the list any more. */
  place: string;
  field: string;
  picker?: Ref<HTMLButtonElement>;
}) {
  const id = useId();
  const { where, minutes } = draft.quiet;
  const listed = (QUIET_MINUTES as readonly number[]).includes(Number(minutes));
  const [other, setOther] = useState(!listed);
  const custom = other || !listed;
  const chosen = where ? (where.type === "chat" ? CHAT : where.id) : "";
  const known = rooms ?? [];
  const options = [
    ...known.map((room) => ({ value: room.id, label: roomLabel(room), typed: room.name })),
    ...(where?.type === "room" && !known.some((room) => room.id === where.id)
      ? [{ value: where.id, label: place || t("routines.quiet.room"), text: place, disabled: true }]
      : []),
    { value: CHAT, label: chatLabel(t("routines.quiet.chat", { bot: bot.name })) },
  ];
  const pick = (value: string) => {
    const next = value === CHAT ? ({ type: "chat" } as const) : ({ type: "room", id: value } as const);
    // A room's silence is answered in the room; the bot's own chat, in the chat.
    set({ quiet: { ...draft.quiet, where: next }, answer: next });
  };
  const length = (value: string) => set({ quiet: { ...draft.quiet, minutes: value } });
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-where`} className="text-[12.5px] font-medium text-muted">
          {t("routines.quiet.which")}
        </span>
        <Select
          ref={picker}
          aria-labelledby={`${id}-where`}
          value={chosen}
          onChange={pick}
          invalid={!!errors.where}
          placeholder={t("routines.quiet.pick")}
          className={clsx(field, "h-[46px]", errors.where && "border-danger")}
          options={options}
        />
        {errors.where && (
          <p role="alert" className="routine-error">
            {errors.where}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-for`} className="text-[12.5px] font-medium text-muted">
          {t("routines.quiet.for")}
        </span>
        <div role="radiogroup" aria-labelledby={`${id}-for`} className="trigger-lengths">
          {[...QUIET_MINUTES, null].map((value, index, all) => {
            const on = value === null ? custom : !custom && Number(minutes) === value;
            const choose = (at: number) => {
              const next = all[at] ?? null;
              setOther(next === null);
              if (next !== null) length(String(next));
            };
            return (
              <button
                key={value ?? "other"}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => choose(index)}
                onKeyDown={rovingKeys(index, all.length, choose)}
                className="trigger-length"
              >
                {value === null ? t("routines.quiet.other") : lengthText(value)}
              </button>
            );
          })}
        </div>
        {custom && (
          <label className="trigger-other flex items-center gap-2 text-[13.5px] text-muted">
            <input
              inputMode="numeric"
              aria-label={t("routines.quiet.minutesLabel")}
              value={minutes}
              onChange={(event) => length(event.target.value)}
              aria-invalid={errors.minutes ? true : undefined}
              className={clsx(field, "h-[42px] !w-[88px]", errors.minutes && "border-danger")}
            />
            {t("routines.quiet.minutes")}
          </label>
        )}
        {errors.minutes ? (
          <p role="alert" className="routine-error">
            {errors.minutes}
          </p>
        ) : (
          <p className="text-[12.5px] leading-[18px] text-muted">{t("routines.quiet.hint")}</p>
        )}
      </div>
    </>
  );
}

const leftMin = (iso: string, from: number) => Math.max(0, Math.ceil((Date.parse(iso) - from) / MIN));
const ageMin = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / MIN));

/** How long the conversation has been quiet and how much is left, or that it ran for this silence. */
export function QuietNow({
  quiet,
  place,
  minutes,
  now,
  zone,
}: {
  quiet: QuietState;
  place: string;
  minutes: number;
  now: number;
  zone: string;
}) {
  // Somebody wrote while the form was open: said once, with what was left.
  const before = useRef<QuietState | null>(null);
  const [again, setAgain] = useState<{ since: string; left: number } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = quiet;
    if (was?.state === "counting" && quiet.state === "counting" && was.since < quiet.since)
      setAgain({ since: quiet.since, left: leftMin(was.dueAt, Date.parse(quiet.since)) });
  }, [quiet]);
  if (quiet.state === "ran")
    return (
      <TriggerCard icon={CircleCheckIcon} tone="ok" title={t("routines.quiet.ran", { at: hourText(quiet.at, zone) })}>
        {place ? t("routines.quiet.ranBody", { room: place }) : t("routines.quiet.ranBodyChat")}
      </TriggerCard>
    );
  if (quiet.state === "paused")
    return (
      <p role="status" className="trigger-now" data-idle="">
        <MoonIcon size={17} aria-hidden="true" className="shrink-0" />
        {t("routines.quiet.paused")}
      </p>
    );
  if (quiet.state === "waiting")
    return (
      <p role="status" className="trigger-now" data-idle="">
        <MoonIcon size={17} aria-hidden="true" className="shrink-0" />
        {quiet.since
          ? t("routines.quiet.past", { ago: lengthText(Math.max(1, ageMin(quiet.since, now))) })
          : t("routines.quiet.nobody")}
      </p>
    );
  const left = leftMin(quiet.dueAt, now);
  const share = Math.min(1, Math.max(0, 1 - (Date.parse(quiet.dueAt) - now) / (minutes * MIN)));
  return (
    <>
      {again?.since === quiet.since && (
        <TriggerCard icon={MessageSquareIcon} title={t("routines.quiet.again")}>
          {t("routines.quiet.againBody", { left: lengthText(again.left), all: lengthText(minutes) })}
        </TriggerCard>
      )}
      <p role="status" className="trigger-now" style={{ "--share": share } as CSSProperties}>
        <HourglassIcon size={17} aria-hidden="true" className="trigger-glass shrink-0" />
        <span className="tabular">
          {left < 1
            ? t("routines.quiet.nowSoon", { ago: lengthText(ageMin(quiet.since, now)) })
            : t("routines.quiet.now", { ago: lengthText(ageMin(quiet.since, now)), left: lengthText(left) })}
        </span>
      </p>
    </>
  );
}

/** It ran as often as it may, and when it goes on. */
export function LimitCard({
  problem,
  now,
  zone,
  note,
}: {
  problem: Extract<TriggerProblem, { why: "limit" }>;
  now: number;
  zone: string;
  note?: string;
}) {
  const count = problem.per === "day" ? RUNS_PER_DAY : RUNS_PER_HOUR;
  return (
    <TriggerCard icon={HourglassIcon} tone="warn" title={t(`routines.trigger.limit.${problem.per}`, { count })}>
      {t("routines.trigger.limitBody", { when: soonText(problem.until, now, zone) })}
      {note && ` ${note}`}
    </TriggerCard>
  );
}

/** What stopped the routine from watching, and the way out. */
export function QuietProblem({
  problem,
  place,
  bot,
  now,
  zone,
  locked,
  onPick,
  onDelete,
  onAdd,
}: {
  problem: TriggerProblem;
  place: string;
  bot: Bot;
  now: number;
  zone: string;
  locked: boolean;
  onPick: () => void;
  onDelete: (() => void) | null;
  onAdd: () => void;
}) {
  const other = (main: boolean) => (
    <CardButton onClick={onPick} main={main} disabled={locked}>
      {t("routines.trigger.pickOther")}
    </CardButton>
  );
  switch (problem.why) {
    case "limit":
      return <LimitCard problem={problem} now={now} zone={zone} />;
    case "gone":
      return (
        <TriggerCard
          icon={TriangleAlertIcon}
          tone="warn"
          title={place ? t("routines.trigger.gone", { room: place }) : t("routines.trigger.goneAny")}
          actions={
            <>
              {other(true)}
              {onDelete && (
                <CardButton onClick={onDelete} disabled={locked}>
                  {t("routines.delete.action")}
                </CardButton>
              )}
            </>
          }
        >
          {t("routines.trigger.goneBody")}
        </TriggerCard>
      );
    case "bot-left":
      return (
        <TriggerCard
          icon={LogOutIcon}
          tone="warn"
          title={t("routines.trigger.left", { bot: bot.name })}
          actions={
            <>
              <CardButton onClick={onAdd} main disabled={locked}>
                {t("routines.trigger.putBack", { bot: bot.name })}
              </CardButton>
              {other(false)}
            </>
          }
        >
          {t("routines.trigger.leftBody")}
        </TriggerCard>
      );
    case "no-access":
      return (
        <TriggerCard
          icon={LockIcon}
          tone="warn"
          title={t("routines.trigger.noAccess", { name: problem.name })}
          actions={other(true)}
        >
          {t("routines.trigger.noAccessBody", { name: problem.name })}
        </TriggerCard>
      );
    default:
      return (
        <TriggerCard icon={TriangleAlertIcon} tone="warn" title={t("routines.trigger.unreadable")}>
          {t("routines.trigger.unreadableBody")}
        </TriggerCard>
      );
  }
}

/** The bot can't answer in the room any more, so the routine is stopped: back in the room, or another place. */
export function AnswerLeft({
  place,
  bot,
  locked,
  onAdd,
  onChat,
}: {
  /** The room's name; empty when it is gone. */
  place: string;
  bot: Bot;
  locked: boolean;
  onAdd: () => void;
  onChat: () => void;
}) {
  return (
    <TriggerCard
      icon={LogOutIcon}
      tone="warn"
      title={place ? t("routines.where.left", { bot: bot.name, room: place }) : t("routines.where.gone")}
      actions={
        <>
          {place && (
            <CardButton onClick={onAdd} main disabled={locked}>
              {t("routines.trigger.putBack", { bot: bot.name })}
            </CardButton>
          )}
          <CardButton onClick={onChat} main={!place} disabled={locked}>
            {t("routines.where.useChat")}
          </CardButton>
        </>
      }
    >
      {t("routines.where.leftBody")}
    </TriggerCard>
  );
}

/** Where a routine Kinbot starts answers: the bot's chat, or a room it is in. */
export function AnswerSelect({
  value,
  watched,
  rooms,
  bot,
  here,
  onChange,
  field,
  label,
}: {
  value: TriggerAnswer | null;
  /** The room it watches, "the room itself". */
  watched: string | null;
  rooms: TriggerRoom[] | null;
  bot: Bot;
  /** Where it answers now, for one that answers in a conversation of its own. */
  here: string;
  onChange: (answer: TriggerAnswer) => void;
  field: string;
  label: string;
}) {
  const chosen = value ? (value.type === "chat" ? CHAT : value.id) : "";
  const chat = t("routines.where.with", { bot: bot.name });
  const named = (room: TriggerRoom) =>
    room.id === watched ? t("routines.where.itself") : t("routines.where.inRoom", { room: room.name });
  const options = [
    ...(value ? [] : [{ value: "", label: chatLabel(here) }]),
    ...(rooms && value?.type === "room" && !rooms.some((room) => room.id === value.id)
      ? [{ value: value.id, label: chatLabel(t("routines.where.away")), disabled: true }]
      : []),
    ...(rooms ?? [])
      .toSorted((a, b) => Number(b.id === watched) - Number(a.id === watched))
      .map((room) => ({ value: room.id, label: chatLabel(named(room)), typed: named(room) })),
    { value: CHAT, label: chatLabel(chat) },
  ];
  return (
    <Select
      aria-label={label}
      value={chosen}
      onChange={(next) => next && onChange(next === CHAT ? { type: "chat" } : { type: "room", id: next })}
      className={clsx(field, "h-[46px]")}
      options={options}
    />
  );
}
