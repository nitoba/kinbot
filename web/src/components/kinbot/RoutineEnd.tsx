// "When it ends" (section 54): the row in a routine's form, the page behind it, and what the routine says once it ended. The gateway
// counts and switches it off (server/routine-end.mts).
import { useState, type ReactNode } from "react";
import {
  lastRun,
  taken,
  MAX_TIMES,
  type EndingTask,
  type RoutineEndRule,
  type RoutineEndView,
} from "../../../../shared/routine-end.mts";
import {
  CalendarClockIcon,
  CalendarDaysIcon,
  CalendarXIcon,
  ListChecksIcon,
  MinusIcon,
  PlusIcon,
  RepeatIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { clipText, whenText } from "../../lib/kinbot/pause";
import { dayText, endLines, lastText, shortDay } from "../../lib/kinbot/routineEnds";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { IconButton, Modal, Pill, Switch } from "../ui";
import { DatePicker } from "./DateField";
import { RadioMark } from "./SettingsKit";

export type EndChoice = { rule: RoutineEndRule | null; notify: boolean };

/** The block in the form: how it ends now, and the way to change it. */
export function RoutineEndBlock({
  end,
  task,
  zone,
  disabled,
  onOpen,
}: {
  end: RoutineEndView | null;
  task: EndingTask | null;
  zone: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  const said = end
    ? task
      ? endLines(end, task, zone)
      : endLines(end, { enabled: false }, zone)
    : { title: t("end.never"), detail: t("end.neverLong") };
  return (
    <section className="routine-block routine-end" data-testid="routine-end">
      <h3 className="routine-block-title">
        <CalendarXIcon size={17} aria-hidden="true" />
        {t("end.title")}
      </h3>
      <div className="flex min-h-[46px] items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium">{said.title}</span>
          <span className="block text-[12.5px] leading-[18px] text-muted">{said.detail}</span>
        </span>
        <Pill variant="soft" disabled={disabled} onClick={onOpen}>
          {end ? t("end.change") : t("end.set")}
        </Pill>
      </div>
    </section>
  );
}

const KINDS = ["never", "day", "times"] as const;
const ICONS = { never: RepeatIcon, day: CalendarDaysIcon, times: ListChecksIcon };
const LABELS = { never: "end.never", day: "end.onDay", times: "end.afterTimes" } as const;

/** The page "When it ends". */
export function RoutineEndDialog({
  bot,
  title,
  when,
  end,
  task,
  zone,
  now,
  onSave,
  onClose,
}: {
  bot: Bot;
  title: string;
  /** "every day, 8:00". */
  when: string;
  end: RoutineEndView | null;
  /** The routine as T3 has it, for the last date; what the form says for a new one. */
  task: EndingTask;
  zone: string;
  now: number;
  onSave: (choice: EndChoice) => Promise<unknown>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<(typeof KINDS)[number]>(end?.rule.type ?? "never");
  const [day, setDay] = useState(end?.rule.type === "day" ? end.rule.day : "");
  const [typed, setTyped] = useState(String(end?.rule.type === "times" ? end.rule.times : 10));
  const [notify, setNotify] = useState(end?.notify ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const times = /^\d{1,4}$/.test(typed) ? Number(typed) : 0;
  const today = new Date(now).toLocaleDateString("en-CA", { timeZone: zone });
  const past = kind === "day" && day !== "" && day < today;
  const rule: RoutineEndRule | null =
    kind === "day" ? { type: "day", day } : kind === "times" ? { type: "times", times } : null;
  const valid = kind === "never" || (kind === "day" ? day !== "" && !past : times >= 1 && times <= MAX_TIMES);
  const byClock = task.schedule?.type === "fixed_time" || task.schedule?.type === "interval";
  // Set anew it counts from now; left as it is, it goes on from what was done.
  const same = end && end.phase === "on" && JSON.stringify(end.rule) === JSON.stringify(rule);
  const last = rule && valid ? lastRun(rule, same ? taken(end) : 0, task, zone) : null;
  const words =
    !rule || !valid
      ? null
      : last
        ? t("end.last", { when: lastText(last.at, zone) })
        : byClock
          ? task.nextRunAt && rule.type === "day"
            ? t("end.lastNone")
            : null
          : rule.type === "times"
            ? t("end.lastEvent", { count: rule.times })
            : t("end.lastEventDay", { day: shortDay(rule.day) });
  const step = (by: number) => setTyped(String(Math.min(MAX_TIMES, Math.max(1, (times || 1) + by))));
  const save = () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    onSave({ rule, notify }).then(onClose, (cause: Error) => {
      setError(cause.message || t("end.error"));
      setBusy(false);
    });
  };
  return (
    <Modal onClose={onClose} bare label={t("end.title")} className="kin-pause-sheet w-full sm:w-[480px]">
      <div className="kin-pause-page" style={botTokens(bot.color)}>
        <header className="kin-pause-head">
          <IconButton onClick={onClose} aria-label={t("pause.close")}>
            <XIcon size={18} />
          </IconButton>
          <Avatar
            shape={bot.shape}
            color={bot.color}
            material={bot.material}
            picture={bot.avatarImage}
            size={40}
            state="idle"
          />
          <div className="min-w-0">
            <h2>{t("end.title")}</h2>
            <p className="kin-end-of">{[title, when].filter(Boolean).join(" · ")}</p>
          </div>
        </header>
        <div className="kin-pause-scroll scroll-thin">
          <h3 id="end-kind" className="kin-pause-label">
            {t("end.ends")}
          </h3>
          <div role="radiogroup" aria-labelledby="end-kind" className="kin-pause-choices">
            {KINDS.map((one) => {
              const Icon = ICONS[one];
              return (
                <button
                  key={one}
                  type="button"
                  role="radio"
                  aria-checked={kind === one}
                  data-selected={kind === one ? "" : undefined}
                  className="kin-pause-choice"
                  onClick={() => setKind(one)}
                >
                  <Icon size={18} aria-hidden="true" />
                  <span>{t(LABELS[one])}</span>
                  <small />
                  <RadioMark on={kind === one} />
                </button>
              );
            })}
          </div>
          {kind === "day" && (
            <div className="kin-end-row fade-up">
              <span>
                <b>{t("end.day")}</b>
                {past && <small role="alert">{t("end.past")}</small>}
              </span>
              <DatePicker
                className="settings-input"
                value={day}
                onChange={setDay}
                clearable={false}
                aria-label={t("end.day")}
                invalid={past}
              />
            </div>
          )}
          {kind === "times" && (
            <div className="kin-end-row fade-up">
              <span>
                <b>{t("end.times")}</b>
                <small>
                  {byClock
                    ? task.nextRunAt
                      ? t("end.timesFrom", { when: whenText(task.nextRunAt, now).replace(/, [^,]*$/, "") })
                      : ""
                    : t("end.timesEvent")}
                </small>
              </span>
              <span className="kin-end-stepper">
                <button type="button" aria-label={t("end.fewer")} disabled={times <= 1} onClick={() => step(-1)}>
                  <MinusIcon size={16} aria-hidden="true" />
                </button>
                <input
                  inputMode="numeric"
                  aria-label={t("end.times")}
                  aria-invalid={!valid || undefined}
                  value={typed}
                  onChange={(event) => setTyped(event.target.value.replace(/\D/g, "").slice(0, 4))}
                />
                <button
                  type="button"
                  aria-label={t("end.moreOne")}
                  disabled={times >= MAX_TIMES}
                  onClick={() => step(1)}
                >
                  <PlusIcon size={16} aria-hidden="true" />
                </button>
              </span>
            </div>
          )}
          {words && (
            <p className="kin-end-last fade-up" role="status">
              <CalendarClockIcon size={18} aria-hidden="true" />
              {words}
            </p>
          )}
          {kind !== "never" && (
            <>
              <h3 className="kin-pause-label">{t("end.atLast")}</h3>
              <div className="kin-end-row">
                <span>
                  <b>{t("end.notify")}</b>
                  <small>{t("end.notifySub")}</small>
                </span>
                <Switch checked={notify} onChange={setNotify} label={t("end.notify")} />
              </div>
              <p className="kin-end-note">{t("end.note")}</p>
            </>
          )}
          {error && (
            <p role="alert" className="kin-end-note text-danger-text">
              {error}
            </p>
          )}
        </div>
        <footer className="kin-pause-foot">
          <Pill disabled={!valid} loading={busy} onClick={save}>
            {t("end.save")}
          </Pill>
          <Pill variant="soft" onClick={onClose}>
            {t("end.cancel")}
          </Pill>
        </footer>
      </div>
    </Modal>
  );
}

/** What a routine says at its end, over its form: the last is running, it is over, or the last failed. */
export function RoutineEndBanner({
  end,
  title,
  event,
  locked,
  onAct,
  onChange,
}: {
  end: RoutineEndView;
  title: string;
  /** Something other than the clock starts it: a time more is asked, not run. */
  event: boolean;
  locked: boolean;
  onAct: (what: "more" | "one" | "never" | "again" | "finish") => void;
  onChange: () => void;
}) {
  const { rule, phase } = end;
  if (phase === "on") return null;
  const button = (what: Parameters<typeof onAct>[0], label: ReactNode, main = false) => (
    <Pill variant={main ? "tonal" : "soft"} disabled={locked} onClick={() => onAct(what)}>
      {label}
    </Pill>
  );
  const over = phase === "over";
  return (
    <section
      className="kin-pause-card kin-end-banner fade-up"
      data-tone={phase === "failed" ? "danger" : "plain"}
      role={phase === "failed" ? "alert" : "status"}
      data-testid="routine-end-banner"
    >
      <span className="kin-end-mark" data-phase={phase} aria-hidden="true">
        {phase === "last" ? <CalendarClockIcon size={20} /> : <CalendarXIcon size={20} />}
      </span>
      <div className="kin-pause-copy">
        <h3>
          {over
            ? t("end.over", { title: clipText(title, 40) })
            : phase === "failed"
              ? t("end.failed")
              : t("end.lastRunning")}
        </h3>
        <p>
          {over
            ? rule.type === "times"
              ? t("end.overTimes", { count: end.done })
              : t("end.overDay", { day: dayText(rule.day) })
            : phase === "failed"
              ? t("end.failedSub")
              : t("end.lastRunningSub")}
        </p>
      </div>
      <div className="kin-pause-actions">
        {over &&
          (rule.type === "times" ? (
            button("more", t("end.more", { count: rule.times }), true)
          ) : (
            <Pill variant="tonal" disabled={locked} onClick={onChange}>
              {t("end.moreDay")}
            </Pill>
          ))}
        {over && button("never", t("end.dontEnd"))}
        {phase === "failed" &&
          (event ? button("one", t("end.more", { count: 1 }), true) : button("again", t("end.again"), true))}
        {phase === "failed" && button("finish", t("end.finish"))}
      </div>
    </section>
  );
}
