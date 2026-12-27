// The editor's Settings tab ("30 · Routines": three blocks, and the technical rest behind "More options"). What it does
// (the name and the message the bot gets), when (how often, the days, the time) and where it answers (its chat, and
// whether to tell you on your phone). The model and the spending limit are "More options", closed until someone wants
// them. Every control here is a field a routine has. What a routine doesn't have (a month day, a time zone of its own, an
// access level) is not drawn.
import { clsx } from "clsx";
import {
  CalendarClockIcon,
  ChevronDownIcon,
  CoinsIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  Settings2Icon,
  TriangleAlertIcon,
  type IconComponent,
} from "../../icons";
import { useId, useRef, type ReactNode } from "react";
import { t } from "../../lib/i18n";
import {
  DAY_TOGGLES,
  EVERY_UNITS,
  FREQUENCIES,
  WEEK_ALL,
  everyEditable,
  onceNote,
  previewText,
  toggleDay,
  unitLabel,
  type DraftErrors,
  type RoutineDraft,
} from "../../lib/kinbot/routineDraft";
import { useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { rovingKeys } from "../../lib/kinbot/roving";
import { routineNotifyCopy } from "../../lib/kinbot/routineNotify";
import { everyText } from "../../lib/kinbot/routines";
import type { Bot, ModelSelection } from "../../lib/types";
import { ModelLabel, ModelPicker } from "../ModelPicker";
import { BotSwitch } from "./BotSwitch";
import { AppFields } from "./RoutineApp";
import {
  AnswerLeft,
  AnswerSelect,
  EventChoice,
  QuietFields,
  QuietNow,
  QuietProblem,
  useTriggerLook,
  useTriggerRooms,
} from "./RoutineTrigger";
import { Select } from "./Select";
import { DateTimeField, TimeField } from "./DateField";
import { RoutineSpend } from "./SpendParts";

const caret = (error: string | undefined) => (error ? "border-danger" : undefined);

const field =
  "w-full rounded-xl border border-line bg-[var(--rw-fill)] px-3.5 text-[14px] text-fg outline-none focus-visible:border-focus";

/** One of the three blocks: its icon and name, then what it holds. */
function Block({ icon: Icon, title, children }: { icon: IconComponent; title: string; children: ReactNode }) {
  return (
    <section className="routine-block">
      <h3 className="routine-block-title">
        <Icon size={17} aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function Field({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-[12.5px] font-medium text-muted">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="routine-error">
          {error}
        </p>
      ) : (
        hint && <p className="text-[12px] text-muted">{hint}</p>
      )}
    </div>
  );
}

export type SetupProps = {
  draft: RoutineDraft;
  onChange: (draft: RoutineDraft) => void;
  /** The errors to show: empty until Save was pressed once. */
  errors: DraftErrors;
  bot: Bot;
  /** The bots a new routine can be given to; null when the routine's bot is fixed. */
  choices: Bot[] | null;
  onBot: (slug: string) => void;
  now: number;
  zone: string;
  /** Deletes the routine; null while it isn't saved. */
  onDelete: (() => void) | null;
  /** Pauses it; null while it isn't saved, or is paused. */
  onPause: (() => void) | null;
  /** Puts the bot back in the room it watches. */
  onJoin: (roomId: string) => void;
  /** The T3 server's zone, named, when it reads differently from the person's own. */
  zoneNote: string | null;
  /** Where it answers, in words, and whether it can be opened. */
  where: { text: string; open: (() => void) | null };
  /** The model control: `own` lets a pick through; otherwise the model is the chat's, shown and not changed here. */
  model: {
    own: boolean;
    note: string;
    /** What the read-only field shows: the model of the chat it follows. */ shown: ModelSelection | null;
    /** (#71) A cheaper model of the same provider, offered as a hint while the model can be changed. */
    cheaper?: ModelSelection | null;
    /** (#71) A run that did not use the model the routine was given, in words. */
    check?: string | null;
  };
  /** The webhook's own private URL, when T3 has published one. */
  webhook: { copy: () => void; signed: boolean; url: string | null } | null;
  notifications: boolean;
  disabled: boolean;
  /** The routine's spending limit, for the "More options" block; null for a routine deleted elsewhere. */
  spend: {
    taskId: string | null;
    title: string;
    provider: string | null | undefined;
    /** The limit as typed, and how to change it: the form's Save saves it. */
    text: string | null;
    onText: (text: string | null) => void;
    /** What about the spending needs the person ("paused by the limit"), said where "More options" is closed. */
    problem: string | null;
  } | null;
  /** Whether "More options" is open: the form opens it when what stops a save is in it. */
  more: boolean;
  onMore: (open: boolean) => void;
  /** (#296) "Only call the AI when there's something new", between where it answers and "More options". */
  check?: ReactNode;
  /** (section 54) When it ends. */
  end?: ReactNode;
  /** (custom roles) Somebody whose role manages routines: the clock starts it, and its model and notices are the owner's. */
  role?: boolean;
};

/** The address, shortened: enough to tell it from another, never the private part. */
const shortUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname.slice(0, 9)}…`;
  } catch {
    return `${url.slice(0, 18)}…`;
  }
};

export function RoutineSetup({
  draft,
  onChange,
  errors,
  bot,
  choices,
  onBot,
  now,
  zone,
  onDelete,
  onPause,
  onJoin,
  zoneNote,
  where,
  model,
  webhook,
  notifications,
  disabled,
  spend,
  more,
  onMore,
  end,
  check,
  role = false,
}: SetupProps) {
  const id = useId();
  const notify = routineNotifyCopy(notifications, bot.name);
  const set = (patch: Partial<RoutineDraft>) => onChange({ ...draft, ...patch });
  const preview = previewText(draft, now);
  const kept = draft.kept?.type === "interval" && !everyEditable(draft.kept) ? draft.kept : null;
  const attention = spend?.problem ?? (model.check ? t("routines.more.attention") : null);
  const frequencies = role ? FREQUENCIES.filter((one) => one.id !== "webhook") : FREQUENCIES;
  const onEvent = draft.frequency === "webhook";
  const byKinbot = onEvent && draft.event !== "webhook";
  const onQuiet = onEvent && draft.event === "quiet";
  const rooms = useTriggerRooms(bot.slug, byKinbot);
  const look = useTriggerLook(draft, now);
  const picker = useRef<HTMLButtonElement>(null);
  // Until another place is chosen in the form: saving it is what changes it.
  const saved = useRoutineTriggers((s) => (draft.taskId ? s.views[draft.taskId] : undefined));
  const answerLeft =
    saved?.problem?.why === "answer-left" &&
    saved.answer?.type === "room" &&
    draft.answer?.type === "room" &&
    draft.answer.id === saved.answer.id
      ? { place: saved.problem.place, room: saved.answer.id }
      : null;
  const watched = onQuiet && draft.quiet.where?.type === "room" ? draft.quiet.where.id : null;
  const clock = zoneNote
    ? t(role ? "roleRoutines.clock.zone" : "routines.clock.zone", { zone: zoneNote })
    : t(role ? "roleRoutines.clock.server" : "routines.clock.server");
  return (
    <div className="flex flex-col gap-6">
      <Block icon={MessageSquareTextIcon} title={t("routines.block.what", { bot: bot.name })}>
        {choices && (
          <Field label={t("routines.field.bot")} htmlFor={`${id}-bot`} error={errors.bot}>
            <Select
              id={`${id}-bot`}
              value={draft.botSlug}
              onChange={onBot}
              disabled={disabled}
              className={clsx(field, "h-[42px]")}
              options={choices.map((choice) => ({ value: choice.slug, label: choice.name }))}
            />
          </Field>
        )}
        <Field label={t("routines.field.name")} htmlFor={`${id}-title`} error={errors.title}>
          <input
            id={`${id}-title`}
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
            disabled={disabled}
            aria-invalid={errors.title ? true : undefined}
            className={clsx(field, "h-[42px]", caret(errors.title))}
          />
        </Field>
        <Field label={t("routines.field.promptLabel")} htmlFor={`${id}-prompt`} error={errors.prompt}>
          <textarea
            id={`${id}-prompt`}
            value={draft.prompt}
            onChange={(event) => set({ prompt: event.target.value })}
            disabled={disabled}
            rows={4}
            placeholder={t(role ? "roleRoutines.placeholder" : "routines.field.promptPlaceholder")}
            aria-invalid={errors.prompt ? true : undefined}
            className={clsx(field, "kf-grow scroll-thin py-3 leading-[1.5]", caret(errors.prompt))}
          />
        </Field>
      </Block>

      <Block icon={CalendarClockIcon} title={t("routines.block.when")}>
        <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
          <legend className="sr-only">{t("routines.block.when")}</legend>
          <div role="radiogroup" aria-label={t("routines.how")} className="routine-segment">
            {frequencies.map(({ id: frequency, label }, index) => (
              <button
                key={frequency}
                type="button"
                role="radio"
                aria-checked={draft.frequency === frequency}
                tabIndex={draft.frequency === frequency ? 0 : -1}
                onClick={() => set({ frequency })}
                onKeyDown={rovingKeys(index, frequencies.length, (next) => set({ frequency: frequencies[next].id }))}
                className="routine-segment-item"
              >
                {label}
              </button>
            ))}
          </div>
          {(draft.frequency === "weekly" || draft.frequency === "daily") && (
            <div role="group" aria-label={t("routines.days")} className="flex gap-1.5">
              {DAY_TOGGLES.map(({ day, letter, name }) => {
                // Daily is every day: all seven are on, and turning one off makes the routine weekly.
                const days = draft.frequency === "daily" ? WEEK_ALL : draft.days;
                const on = days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={on}
                    aria-label={name}
                    onClick={() =>
                      set(
                        draft.frequency === "daily"
                          ? { frequency: "weekly", days: toggleDay(WEEK_ALL, day) }
                          : { days: toggleDay(draft.days, day) },
                      )
                    }
                    className={clsx(
                      "kin-day routine-day grid flex-1 place-items-center rounded-xl border text-[13.5px] font-semibold",
                      on ? "border-bot bg-bot-bg text-bot-text" : "border-line bg-[var(--rw-fill)] text-muted",
                    )}
                  >
                    {letter}
                  </button>
                );
              })}
            </div>
          )}
          {errors.days && (
            <p role="alert" className="routine-error">
              {errors.days}
            </p>
          )}
          {(draft.frequency === "daily" || draft.frequency === "weekly") && (
            <div className="flex flex-col gap-1.5">
              <span className="relative block">
                <TimeField
                  aria-label={t("routines.time")}
                  value={draft.time}
                  onChange={(time) => set({ time })}
                  invalid={!!errors.time}
                  className={clsx(field, "h-[46px]", caret(errors.time))}
                />
              </span>
              {errors.time && (
                <p role="alert" className="routine-error">
                  {errors.time}
                </p>
              )}
            </div>
          )}
          {draft.frequency === "once" && (
            <div className="flex flex-col gap-1.5">
              <DateTimeField
                aria-label={t("routines.dateTime")}
                value={draft.onceAt}
                onChange={(onceAt) => set({ onceAt })}
                invalid={!!errors.onceAt}
                className={clsx(field, "h-[46px]", caret(errors.onceAt))}
              />
              {errors.onceAt ? (
                <p role="alert" className="routine-error">
                  {errors.onceAt}
                </p>
              ) : (
                onceNote(draft) && <p className="text-[12px] text-warn-text">{onceNote(draft)}</p>
              )}
            </div>
          )}
          {draft.frequency === "interval" &&
            (kept?.type === "interval" ? (
              <p className="text-[13.5px]">{everyText(kept.everyMs)}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-[13.5px] text-muted">{t("routines.every")}</span>
                  <input
                    inputMode="numeric"
                    aria-label={t("routines.howMany")}
                    value={draft.every}
                    onChange={(event) => set({ every: event.target.value })}
                    aria-invalid={errors.every ? true : undefined}
                    className={clsx(field, "h-[42px] w-[80px]", caret(errors.every))}
                  />
                  <Select
                    aria-label={t("routines.unit")}
                    value={draft.unit}
                    onChange={(unit) => set({ unit })}
                    className={clsx(field, "h-[42px] w-[130px]")}
                    options={EVERY_UNITS.map((unit) => ({ value: unit, label: unitLabel(unit) }))}
                  />
                </div>
                {errors.every && (
                  <p role="alert" className="routine-error">
                    {errors.every}
                  </p>
                )}
              </div>
            ))}
          {onEvent && (
            <EventChoice
              value={draft.event}
              onChange={(event) =>
                set({ event, answer: event === "app" ? (draft.answer ?? { type: "chat" }) : draft.answer })
              }
            />
          )}
          {onQuiet && (
            <QuietFields
              key={bot.slug}
              draft={draft}
              set={set}
              errors={errors}
              bot={bot}
              rooms={rooms}
              place={look?.place ?? ""}
              field={field}
              picker={picker}
            />
          )}
          {onQuiet && look?.problem && look.problem.why !== "answer-left" && (
            <QuietProblem
              problem={look.problem}
              place={look.place}
              bot={bot}
              now={now}
              zone={zone}
              locked={disabled}
              onPick={() => {
                picker.current?.focus();
                picker.current?.click();
              }}
              onDelete={onDelete}
              onAdd={() => watched && onJoin(watched)}
            />
          )}
          {onQuiet && look?.quiet && (
            <QuietNow
              key={JSON.stringify(draft.quiet)}
              quiet={look.quiet}
              place={look.place}
              minutes={Number(draft.quiet.minutes)}
              now={now}
              zone={zone}
            />
          )}
          {onEvent && draft.event === "app" && (
            <AppFields
              key={bot.slug}
              draft={draft}
              set={set}
              errors={errors}
              bot={bot}
              now={now}
              zone={zone}
              field={field}
              locked={disabled}
              onPause={onPause}
            />
          )}
          {onEvent && !byKinbot && (
            <div className="routine-address">
              <p className="text-[13px] font-medium">{t("routines.webhook.title")}</p>
              <p className="text-[12.5px] text-muted">
                {webhook ? t("routines.webhook.ready") : t("routines.webhook.pending")}
              </p>
              {webhook && (
                <div className="routine-address-row">
                  <code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
                    {webhook.url ? shortUrl(webhook.url) : t("routines.webhook.noUrl")}
                  </code>
                  <button type="button" onClick={webhook.copy} className="routine-copy">
                    {t("routines.webhook.copy")}
                  </button>
                </div>
              )}
              {webhook && (
                <p className="text-[12px] text-muted">
                  {webhook.signed ? t("routines.webhook.secret") : t("routines.webhook.noSecret")}
                </p>
              )}
            </div>
          )}
          <div className="routine-preview">
            {preview && <p>{preview}</p>}
            {(draft.frequency === "daily" || draft.frequency === "weekly" || draft.frequency === "once") &&
              !errors.time &&
              !errors.onceAt && <p className="text-[12px] text-text-subtle">{clock}</p>}
          </div>
        </fieldset>
      </Block>

      <Block icon={MessageCircleIcon} title={t("routines.block.where", { bot: bot.name })}>
        {byKinbot && answerLeft && (
          <AnswerLeft
            place={answerLeft.place}
            bot={bot}
            locked={disabled}
            onAdd={() => onJoin(answerLeft.room)}
            onChat={() => set({ answer: { type: "chat" } })}
          />
        )}
        {byKinbot && (
          <AnswerSelect
            value={draft.answer}
            watched={watched}
            rooms={rooms}
            bot={bot}
            here={where.text}
            onChange={(answer) => set({ answer })}
            field={field}
            label={t("routines.block.where", { bot: bot.name })}
          />
        )}
        <div className="routine-readonly" hidden={byKinbot}>
          <span className="min-w-0 flex-1 truncate">{where.text}</span>
          {where.open && (
            <button
              type="button"
              onClick={where.open}
              className="kf-hit shrink-0 text-[12.5px] text-fg underline-offset-2 hover:underline"
            >
              {t("routines.open")}
            </button>
          )}
        </div>
        {role && where.text === t("roleRoutines.where.history") && (
          <p className="text-[12.5px] text-muted">{t("roleRoutines.where.historyHint")}</p>
        )}
        {!role && (
          <div className="flex min-h-[46px] items-center gap-3 py-1">
            <span className="min-w-0 flex-1">
              <span id={`${id}-finish`} className="block text-[14px] font-medium">
                {notify.label}
              </span>
              <span className="block text-[12.5px] text-muted">{notify.hint}</span>
            </span>
            <BotSwitch
              checked={draft.notifyFinished}
              onChange={(notifyFinished) => set({ notifyFinished })}
              label={notify.label}
              disabled={disabled || !notifications}
            />
          </div>
        )}
      </Block>

      {end}
      {check}

      {!role && (
        <section className="routine-more" data-open={more ? "" : undefined}>
          <button
            type="button"
            aria-expanded={more}
            aria-controls={`${id}-more`}
            onClick={() => onMore(!more)}
            className="routine-more-toggle"
          >
            <Settings2Icon size={17} aria-hidden="true" className="shrink-0 text-muted" />
            <span className="text-[14px] font-medium">{t("routines.more.title")}</span>
            {attention && !more ? (
              <span data-more-problem="" className="routine-more-problem">
                <TriangleAlertIcon size={15} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 truncate">{attention}</span>
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{t("routines.more.hint")}</span>
            )}
            <ChevronDownIcon size={16} aria-hidden="true" className="routine-more-caret shrink-0 text-muted" />
          </button>
          <div id={`${id}-more`} className="routine-more-body" inert={!more}>
            <div className="routine-more-inner">
              <Field label={t("routines.field.model")} hint={model.note}>
                {model.own ? (
                  <ModelPicker
                    value={draft.model}
                    onChange={(selection: ModelSelection) => set({ model: selection })}
                    title={t("routines.model.pickTitle")}
                    triggerClassName="routine-model"
                  />
                ) : (
                  <div className="routine-readonly">
                    <ModelLabel value={model.shown} />
                  </div>
                )}
                {model.own && model.cheaper && (
                  <div className="kin-model-tip flex items-center gap-2 rounded-xl bg-fill-1 px-3 py-2 text-[12.5px] text-muted">
                    <CoinsIcon size={14} aria-hidden="true" className="kin-model-coin shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="inline-flex items-center gap-1 align-middle text-fg">
                        <ModelLabel value={model.cheaper} />
                      </span>{" "}
                      {t("routines.model.cheaper")}
                    </span>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => model.cheaper && set({ model: model.cheaper })}
                      className="kin-model-use shrink-0 rounded-md px-2 py-1 text-[12.5px] font-medium text-fg hover:bg-hover disabled:opacity-50"
                    >
                      {t("routines.model.use")}
                    </button>
                  </div>
                )}
                {model.check && (
                  <p
                    role="status"
                    className="kin-model-tip flex items-start gap-2 rounded-xl bg-warn-bg px-3 py-2 text-[12.5px] text-warn-text"
                  >
                    <TriangleAlertIcon size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <span>{model.check}</span>
                  </p>
                )}
              </Field>
              {spend && (
                <RoutineSpend
                  taskId={spend.taskId}
                  title={spend.title}
                  provider={spend.provider}
                  typed={{ text: spend.text, set: spend.onText }}
                />
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
