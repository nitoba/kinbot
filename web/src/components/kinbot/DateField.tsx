// The app's date and time fields, in place of the browser's <input type="date|time|datetime-local">, whose
// pickers are the operating system's. DatePicker opens a month grid, TimeField is a typed field with a list of hours and
// minutes, DateTimeField is the two side by side. The values keep the browser's formats (lib/kinbot/dateFields.ts), so
// nothing saved changes. The grid is a roving-focus calendar: arrows move by day and week, Home/End to the week's ends,
// PageUp/PageDown by month (with Shift, by year), Enter or Space chooses, Escape closes.
import { clsx } from "clsx";
import { CalendarDaysIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon } from "../../icons";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  firstWeekday,
  formatDate,
  joinDateTime,
  monthGrid,
  parseDate,
  parseTime,
  shiftDays,
  shiftMonths,
  shiftTime,
  splitDateTime,
  timeParts,
  todayYmd,
  type Ymd,
} from "../../lib/kinbot/dateFields";
import { getLocale, t } from "../../lib/i18n";
import { Popup } from "./Popup";

/** The language dates are named in: the app's, in the browser's own variety of it (an English reader's en-GB). */
const dateLanguage = () => {
  const browser = typeof navigator === "undefined" ? "" : (navigator.language ?? "");
  return browser.split("-")[0] === getLocale().split("-")[0] ? browser : getLocale();
};

/** "7:30", the way a time is read; the value keeps its "07:30". */
const readable = (value: string) => value.replace(/^0(?=\d:)/, "");

const sameDay = (a: Ymd, b: Ymd) => a.y === b.y && a.m === b.m && a.d === b.d;

const dayLabel = (date: Ymd) =>
  new Date(date.y, date.m - 1, date.d).toLocaleDateString(dateLanguage(), { dateStyle: "full" });

export function DatePicker({
  value,
  onChange,
  id,
  className,
  placeholder = t("date.pick"),
  clearable = true,
  disabled,
  invalid,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
}: {
  /** "YYYY-MM-DD", or "" for no date. */
  value: string;
  onChange: (value: string) => void;
  id?: string;
  /** The trigger's box, as the browser's field's `className` was. */
  className?: string;
  placeholder?: string;
  /** A "Clear" button in the grid, for a date that may be left out. */
  clearable?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = parseDate(value);
  return (
    <>
      <button
        ref={trigger}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        data-value={value}
        disabled={disabled}
        onClick={() => setOpen((now) => !now)}
        className={clsx("kin-select flex min-w-0 items-center gap-2 text-left", !chosen && "text-faint", className)}
      >
        <CalendarDaysIcon size={14} aria-hidden="true" className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">
          {chosen
            ? new Date(chosen.y, chosen.m - 1, chosen.d).toLocaleDateString(dateLanguage(), { dateStyle: "medium" })
            : placeholder}
        </span>
      </button>
      {open && (
        <Popup
          anchor={trigger}
          onClose={() => setOpen(false)}
          role="dialog"
          label={t("date.choose")}
          want={330}
          autoFocus
          className="kin-calendar-pop"
        >
          <Calendar
            chosen={chosen}
            clearable={clearable && !!chosen}
            onPick={(date) => {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
              onChange(date === null ? "" : formatDate(date));
            }}
          />
        </Popup>
      )}
    </>
  );
}

function Calendar({
  chosen,
  clearable,
  onPick,
}: {
  chosen: Ymd | null;
  clearable: boolean;
  onPick: (date: Ymd | null) => void;
}) {
  const today = useMemo(() => todayYmd(), []);
  const [cursor, setCursor] = useState<Ymd>(chosen ?? today);
  const first = useMemo(() => firstWeekday(dateLanguage()), []);
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const titleId = useId();
  const weeks = monthGrid(cursor.y, cursor.m, first);
  const weekdays = weeks[0].map((day) =>
    new Date(day.y, day.m - 1, day.d).toLocaleDateString(dateLanguage(), { weekday: "short" }),
  );

  useEffect(() => {
    if (!moved.current) return;
    grid.current?.querySelector<HTMLElement>(`[data-date="${formatDate(cursor)}"]`)?.focus({ preventScroll: true });
  }, [cursor]);

  const go = (next: Ymd) => {
    moved.current = true;
    setCursor(next);
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key, shiftKey } = event;
    const next =
      key === "ArrowRight"
        ? shiftDays(cursor, 1)
        : key === "ArrowLeft"
          ? shiftDays(cursor, -1)
          : key === "ArrowDown"
            ? shiftDays(cursor, 7)
            : key === "ArrowUp"
              ? shiftDays(cursor, -7)
              : key === "Home"
                ? shiftDays(cursor, -((new Date(cursor.y, cursor.m - 1, cursor.d).getDay() - first + 7) % 7))
                : key === "End"
                  ? shiftDays(cursor, 6 - ((new Date(cursor.y, cursor.m - 1, cursor.d).getDay() - first + 7) % 7))
                  : key === "PageDown"
                    ? shiftMonths(cursor, shiftKey ? 12 : 1)
                    : key === "PageUp"
                      ? shiftMonths(cursor, shiftKey ? -12 : -1)
                      : null;
    if (!next) return;
    event.preventDefault();
    go(next);
  };

  return (
    <div className="kin-calendar">
      <div className="kin-calendar-head">
        <button
          type="button"
          aria-label={t("date.prevMonth")}
          className="kin-calendar-nav"
          onClick={() => go(shiftMonths(cursor, -1))}
        >
          <ChevronLeftIcon size={16} aria-hidden="true" />
        </button>
        <div id={titleId} aria-live="polite" className="kin-calendar-title">
          {new Date(cursor.y, cursor.m - 1, 1).toLocaleDateString(dateLanguage(), { month: "long", year: "numeric" })}
        </div>
        <button
          type="button"
          aria-label={t("date.nextMonth")}
          className="kin-calendar-nav"
          onClick={() => go(shiftMonths(cursor, 1))}
        >
          <ChevronRightIcon size={16} aria-hidden="true" />
        </button>
      </div>
      <div ref={grid} role="grid" aria-labelledby={titleId} onKeyDown={keys}>
        <div role="row" className="kin-calendar-week">
          {weekdays.map((name, index) => (
            <span key={index} role="columnheader" className="kin-calendar-weekday">
              {name}
            </span>
          ))}
        </div>
        {weeks.map((week, row) => (
          <div key={row} role="row" className="kin-calendar-week">
            {week.map((day) => {
              const selected = !!chosen && sameDay(day, chosen);
              return (
                <span key={formatDate(day)} role="gridcell" aria-selected={selected}>
                  <button
                    type="button"
                    tabIndex={sameDay(day, cursor) ? 0 : -1}
                    data-date={formatDate(day)}
                    data-today={sameDay(day, today) || undefined}
                    data-outside={!day.inMonth || undefined}
                    data-selected={selected || undefined}
                    aria-label={dayLabel(day)}
                    aria-current={sameDay(day, today) ? "date" : undefined}
                    className="kin-calendar-day"
                    onClick={() => onPick({ y: day.y, m: day.m, d: day.d })}
                  >
                    {day.d}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <div className="kin-calendar-foot">
        <button type="button" className="kin-calendar-link" onClick={() => onPick(today)}>
          {t("date.today")}
        </button>
        {clearable && (
          <button type="button" className="kin-calendar-link" onClick={() => onPick(null)}>
            {t("date.clear")}
          </button>
        )}
      </div>
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

export function TimeField({
  value,
  onChange,
  id,
  className,
  invalid,
  disabled,
  "aria-label": ariaLabel = t("date.time"),
  "aria-describedby": describedBy,
}: {
  /** "HH:mm" (24 hours), or "" until a whole time is typed. */
  value: string;
  onChange: (value: string) => void;
  id?: string;
  /** The typed field's box, as the browser's field's `className` was. */
  className?: string;
  invalid?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const [text, setText] = useState(() => readable(value));
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const clock = useRef<HTMLButtonElement>(null);
  // The text keeps what is being typed ("7:"); only a value that someone else changed replaces it.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if ((parseTime(text) ?? "") !== value) setText(readable(value));
  }
  const emit = (next: string) => {
    setText(next);
    onChange(parseTime(next) ?? "");
  };
  const parts = timeParts(parseTime(text) ?? "");
  return (
    <span ref={box} className="kin-time relative block">
      <button
        ref={clock}
        type="button"
        tabIndex={-1}
        disabled={disabled}
        aria-label={t("date.pickTime")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((now) => !now)}
        className="kin-time-button"
      >
        <ClockIcon size={17} aria-hidden="true" />
      </button>
      <ChevronDownIcon size={15} aria-hidden="true" className="kin-time-chevron" data-open={open || undefined} />
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="HH:MM" // i18n-ok: the shape of a time, the same in both languages
        maxLength={5}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        value={text}
        onChange={(event) => emit(event.target.value)}
        onBlur={() => {
          const whole = parseTime(text);
          if (whole) setText(readable(whole));
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const shifted = shiftTime(
            parseTime(text) ?? "",
            (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 60 : 1),
          );
          emit(readable(shifted));
        }}
        className={clsx("kin-time-field tabular pr-9 pl-10", className)}
      />
      {open && (
        <Popup
          anchor={box}
          onClose={() => setOpen(false)}
          role="dialog"
          label={t("date.chooseTime")}
          want={260}
          autoFocus
          className="kin-time-pop"
        >
          <div className="kin-time-columns">
            <TimeColumn
              label={t("date.hours")}
              items={HOURS}
              current={parts ? HOURS[parts.h] : null}
              onPick={(hour) => emit(readable(`${hour}:${parts ? MINUTES[parts.m] : "00"}`))}
            />
            <TimeColumn
              label={t("date.minutes")}
              items={MINUTES}
              current={parts ? MINUTES[parts.m] : null}
              onPick={(minute) => emit(readable(`${parts ? HOURS[parts.h] : "09"}:${minute}`))}
            />
          </div>
          <button
            type="button"
            className="kin-calendar-link kin-time-done"
            onClick={() => {
              setOpen(false);
              clock.current?.focus({ preventScroll: true });
            }}
          >
            {t("date.done")}
          </button>
        </Popup>
      )}
    </span>
  );
}

function TimeColumn({
  label,
  items,
  current,
  onPick,
}: {
  label: string;
  items: string[];
  current: string | null;
  onPick: (item: string) => void;
}) {
  const column = useRef<HTMLDivElement>(null);
  useEffect(() => {
    column.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "center" });
  }, []);
  return (
    <div ref={column} role="listbox" aria-label={label} className="kin-time-column scroll-thin">
      {items.map((item, index) => (
        <button
          key={item}
          type="button"
          role="option"
          aria-selected={item === current}
          tabIndex={item === current || (current === null && index === 0) ? 0 : -1}
          className="kin-time-option"
          onKeyDown={(event) => {
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            (event.currentTarget.parentElement?.children[index + step] as HTMLElement | undefined)?.focus();
          }}
          onClick={() => onPick(item)}
        >
          {item}
        </button>
      ))}
    </div>
  );
}

/** A date and a time as one value, "YYYY-MM-DDTHH:mm", or "" until both are set (the browser's datetime-local field). */
export function DateTimeField({
  value,
  onChange,
  id,
  className,
  invalid,
  disabled,
  "aria-label": ariaLabel = t("date.dateAndTime"),
  "aria-describedby": describedBy,
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  className?: string;
  invalid?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
}) {
  const [parts, setParts] = useState(() => splitDateTime(value));
  // A half is kept while the other is still empty ("" is the whole value then); a new whole value replaces both.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== "" || joinDateTime(parts.date, parts.time) !== "") setParts(splitDateTime(value));
  }
  const set = (next: { date: string; time: string }) => {
    setParts(next);
    onChange(joinDateTime(next.date, next.time));
  };
  return (
    <div role="group" aria-label={ariaLabel} data-value={value} className="flex min-w-0 flex-wrap items-center gap-2">
      <DatePicker
        id={id}
        value={parts.date}
        onChange={(date) => set({ ...parts, date })}
        clearable={false}
        disabled={disabled}
        invalid={invalid}
        aria-label={t("date.date")}
        aria-describedby={describedBy}
        className={clsx(className, "w-[150px]")}
      />
      <span className="block w-[122px]">
        <TimeField
          value={parts.time}
          onChange={(time) => set({ ...parts, time })}
          disabled={disabled}
          invalid={invalid}
          aria-label={t("date.time")}
          className={clsx(className, "w-full")}
        />
      </span>
    </div>
  );
}
