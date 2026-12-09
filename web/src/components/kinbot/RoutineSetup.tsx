// The editor's Setup tab ("Task", "When", "Where", "Model" and "Tell me" in the Routines frames). Every control
// here is a field a routine has: its name, prompt, trigger, model and the "when it finishes" alert. What a routine
// doesn't have (a month day, a time zone of its own, an access level) is not drawn.
import { clsx } from "clsx";
import { CoinsIcon, TriangleAlertIcon } from "../../icons";
import { useId, type ReactNode } from "react";
import {
  DAY_TOGGLES,
  EVERY_UNITS,
  FREQUENCIES,
  WEEK_ALL,
  everyEditable,
  onceNote,
  previewText,
  toggleDay,
  type DraftErrors,
  type RoutineDraft,
} from "../../lib/kinbot/routineDraft";
import { rovingKeys } from "../../lib/kinbot/roving";
import { routineNotifyCopy } from "../../lib/kinbot/routineNotify";
import { everyText } from "../../lib/kinbot/routines";
import type { Bot, ModelSelection } from "../../lib/types";
import { ModelLabel, ModelPicker } from "../ModelPicker";
import { BotSwitch } from "./BotSwitch";
import { Select } from "./Select";
import { DateTimeField, TimeField } from "./DateField";

const caret = (error: string | undefined) => (error ? "border-danger" : undefined);

const field =
  "w-full rounded-lg border border-line bg-fill-1 px-3 text-[13.5px] text-fg outline-none focus-visible:border-focus";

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
        <p role="alert" className="text-[12px] text-danger-text">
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
  webhook: { copy: () => void; signed: boolean } | null;
  notifications: boolean;
  disabled: boolean;
};

export function RoutineSetup({
  draft,
  onChange,
  errors,
  bot,
  choices,
  onBot,
  now,
  zoneNote,
  where,
  model,
  webhook,
  notifications,
  disabled,
}: SetupProps) {
  const id = useId();
  const notify = routineNotifyCopy(notifications, bot.name);
  const set = (patch: Partial<RoutineDraft>) => onChange({ ...draft, ...patch });
  const preview = previewText(draft, now);
  const kept = draft.kept?.type === "interval" && !everyEditable(draft.kept) ? draft.kept : null;
  const clock = zoneNote
    ? `In ${zoneNote}, the T3 server's time zone.`
    : "On the T3 server's clock, which keeps its own daylight saving.";
  return (
    <div className="flex flex-col gap-4">
      {choices && (
        <Field label="Which bot" htmlFor={`${id}-bot`} error={errors.bot}>
          <Select
            id={`${id}-bot`}
            value={draft.botSlug}
            onChange={onBot}
            disabled={disabled}
            className={clsx(field, "h-[38px]")}
            options={choices.map((choice) => ({ value: choice.slug, label: choice.name }))}
          />
        </Field>
      )}
      <Field label="Name" htmlFor={`${id}-title`} error={errors.title}>
        <input
          id={`${id}-title`}
          value={draft.title}
          onChange={(event) => set({ title: event.target.value })}
          disabled={disabled}
          aria-invalid={errors.title ? true : undefined}
          className={clsx(field, "h-[38px]", caret(errors.title))}
        />
      </Field>
      <Field label={`What ${bot.name} should do`} htmlFor={`${id}-prompt`} error={errors.prompt}>
        <textarea
          id={`${id}-prompt`}
          value={draft.prompt}
          onChange={(event) => set({ prompt: event.target.value })}
          disabled={disabled}
          rows={4}
          aria-invalid={errors.prompt ? true : undefined}
          className={clsx(field, "resize-y py-2.5 leading-[1.45]", caret(errors.prompt))}
        />
      </Field>

      <fieldset className="flex flex-col gap-2.5" disabled={disabled}>
        <legend className="mb-1.5 text-[12.5px] font-medium text-muted">When</legend>
        <div role="radiogroup" aria-label="How often" className="flex gap-0.5 rounded-lg bg-fill-1 p-0.5">
          {FREQUENCIES.map(({ id: frequency, label }, index) => (
            <button
              key={frequency}
              type="button"
              role="radio"
              aria-checked={draft.frequency === frequency}
              tabIndex={draft.frequency === frequency ? 0 : -1}
              onClick={() => set({ frequency })}
              onKeyDown={rovingKeys(index, FREQUENCIES.length, (next) => set({ frequency: FREQUENCIES[next].id }))}
              className={clsx(
                "h-7 flex-1 rounded-md px-1 text-[12.5px] font-medium max-md:h-9",
                draft.frequency === frequency ? "bg-fill-2 text-fg" : "text-muted hover:text-fg",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {(draft.frequency === "weekly" || draft.frequency === "daily") && (
          <div role="group" aria-label="Days" className="flex gap-1">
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
                    "kin-day grid h-[34px] flex-1 place-items-center rounded-lg border text-[12.5px] font-medium max-md:h-10",
                    on ? "border-bot-ring bg-bot-bg text-bot-text" : "border-line bg-fill-1 text-muted",
                  )}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        )}
        {errors.days && (
          <p role="alert" className="text-[12px] text-danger-text">
            {errors.days}
          </p>
        )}
        {(draft.frequency === "daily" || draft.frequency === "weekly") && (
          <div className="flex flex-col gap-1.5">
            <span className="relative block w-[150px]">
              <TimeField
                aria-label="Time"
                value={draft.time}
                onChange={(time) => set({ time })}
                invalid={!!errors.time}
                className={clsx(field, "h-[38px]", caret(errors.time))}
              />
            </span>
            {errors.time && (
              <p role="alert" className="text-[12px] text-danger-text">
                {errors.time}
              </p>
            )}
            <p className="text-[12px] text-muted">{clock}</p>
          </div>
        )}
        {draft.frequency === "once" && (
          <div className="flex flex-col gap-1.5">
            <DateTimeField
              aria-label="Date and time"
              value={draft.onceAt}
              onChange={(onceAt) => set({ onceAt })}
              invalid={!!errors.onceAt}
              className={clsx(field, "h-[38px]", caret(errors.onceAt))}
            />
            {errors.onceAt ? (
              <p role="alert" className="text-[12px] text-danger-text">
                {errors.onceAt}
              </p>
            ) : (
              <>
                {onceNote(draft) && <p className="text-[12px] text-warn-text">{onceNote(draft)}</p>}
                <p className="text-[12px] text-muted">{clock}</p>
              </>
            )}
          </div>
        )}
        {draft.frequency === "interval" &&
          (kept?.type === "interval" ? (
            <p className="text-[13px]">{everyText(kept.everyMs)}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-muted">Every</span>
                <input
                  inputMode="numeric"
                  aria-label="How many"
                  value={draft.every}
                  onChange={(event) => set({ every: event.target.value })}
                  aria-invalid={errors.every ? true : undefined}
                  className={clsx(field, "h-[38px] w-[80px]", caret(errors.every))}
                />
                <Select
                  aria-label="Unit"
                  value={draft.unit}
                  onChange={(unit) => set({ unit })}
                  className={clsx(field, "h-[38px] w-[120px]")}
                  options={EVERY_UNITS.map((unit) => ({ value: unit, label: unit }))}
                />
              </div>
              {errors.every && (
                <p role="alert" className="text-[12px] text-danger-text">
                  {errors.every}
                </p>
              )}
            </div>
          ))}
        {draft.frequency === "webhook" && (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-fill-1 px-3 py-2.5">
            <p className="text-[12.5px] text-muted">
              {webhook
                ? "POST to its private URL to run the routine."
                : "T3 makes a private URL for it when you save. POST to it to run the routine."}
            </p>
            {webhook && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={webhook.copy}
                  className="h-[30px] rounded-lg border border-line px-3 text-[13px] hover:bg-hover"
                >
                  Copy URL
                </button>
                <span className="text-[12px] text-muted">{webhook.signed ? "Secret set" : "No secret"}</span>
              </div>
            )}
          </div>
        )}
        {preview && <p className="text-[12px] text-muted">{preview}</p>}
      </fieldset>

      <Field label={`Where ${bot.name} answers`}>
        <div className="flex min-h-[38px] items-center gap-2 rounded-lg border border-line bg-fill-1 px-3 text-[13.5px]">
          <span className="min-w-0 flex-1 truncate">{where.text}</span>
          {where.open && (
            <button
              type="button"
              onClick={where.open}
              className="shrink-0 text-[12.5px] text-fg underline-offset-2 hover:underline"
            >
              Open
            </button>
          )}
        </div>
      </Field>

      <Field label="Model" hint={model.note}>
        {model.own ? (
          <ModelPicker
            value={draft.model}
            onChange={(selection: ModelSelection) => set({ model: selection })}
            title="Model for this routine"
            triggerClassName="min-h-[38px]"
          />
        ) : (
          <div className="flex min-h-[38px] items-center gap-2 rounded-lg border border-line bg-fill-1 px-3 text-[13.5px]">
            <ModelLabel value={model.shown} />
          </div>
        )}
        {model.own && model.cheaper && (
          <div className="kin-model-tip flex items-center gap-2 rounded-lg bg-fill-1 px-3 py-2 text-[12.5px] text-muted">
            <CoinsIcon size={14} aria-hidden="true" className="kin-model-coin shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="inline-flex items-center gap-1 align-middle text-fg">
                <ModelLabel value={model.cheaper} />
              </span>{" "}
              costs less. A routine like this usually runs fine on it.
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => model.cheaper && set({ model: model.cheaper })}
              className="kin-model-use shrink-0 rounded-md px-2 py-1 text-[12.5px] font-medium text-fg hover:bg-hover disabled:opacity-50"
            >
              Use it
            </button>
          </div>
        )}
        {model.check && (
          <p
            role="status"
            className="kin-model-tip flex items-start gap-2 rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] text-warn-text"
          >
            <TriangleAlertIcon size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{model.check}</span>
          </p>
        )}
      </Field>

      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-muted">Tell me</span>
        <div className="flex min-h-[46px] items-center gap-3 py-1.5">
          <span className="min-w-0 flex-1">
            <span id={`${id}-finish`} className="block text-[13px]">
              {notify.label}
            </span>
            <span className="block text-[12px] text-muted">{notify.hint}</span>
          </span>
          <BotSwitch
            checked={draft.notifyFinished}
            onChange={(notifyFinished) => set({ notifyFinished })}
            label={notify.label}
            disabled={disabled || !notifications}
          />
        </div>
      </div>
    </div>
  );
}
