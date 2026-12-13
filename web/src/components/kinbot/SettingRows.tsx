// The pieces every Settings section is made of (delivery 8): a card of rows, a row (label, helper, control on the
// right, its save state beside the control), a text field that saves on blur or Enter, a select and a switch that save
// on change. The label and helper of a row come from `lib/kinbot/settingsModel.ts`, so the page says what search reads.
import { clsx } from "clsx";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { SECTIONS, type SettingRow } from "../../lib/kinbot/settingsModel";
import type { FieldState } from "../../lib/kinbot/fieldSave";
import { Pill, Switch } from "../ui";
import { Select } from "../SettingsParts";
import { Highlight } from "./Highlight";
import { Row, Saved, SectionHead, Tile } from "./finish";
import { Segmented } from "./SettingsKit";
import { ROW_ICON } from "./settingIcons";
import { t } from "../../lib/i18n";
import { useFieldSave, useFieldStatus, type FieldSave } from "./useFieldSave";

/** What the page is searching for, and the rows of the open section that match it. */
export const SettingsView = createContext<{ query: string; hits: ReadonlySet<string> | undefined }>({
  query: "",
  hits: undefined,
});

/**
 * On a phone, the places in a section's own head that the section fills: under its name and at the right of it. Null on a wide
 * screen, where a section keeps what it draws in itself.
 */
export const SettingsHeadSlots = createContext<{ note: HTMLElement | null; aside: HTMLElement | null } | null>(null);

const ENTRIES = new Map<string, SettingRow>(
  SECTIONS.flatMap((section) => section.rows.map((entry) => [entry.id, entry] as const)),
);

export function entryOf(id: string): SettingRow {
  const entry = ENTRIES.get(id);
  // i18n-ok: a developer error
  if (!entry) throw new Error(`No Settings row "${id}"`);
  return entry;
}

/**
 * Saving…, ✓ Saved, or the reason it didn't save and Try again. Nothing while the field is at rest. Each state arrives
 * with a small rise and the ✓ pops; "✓ Saved" fades out when its time is up (`useFieldStatus`).
 */
export function FieldStatus({ field }: { field: Pick<FieldSave, "state" | "retry"> }) {
  const { retry } = field;
  const { state, leaving } = useFieldStatus(field.state);
  if (state.kind === "idle") return null;
  if (state.kind === "saving")
    return (
      <span
        key="saving"
        role="status"
        data-leaving={leaving || undefined}
        className="kin-swap kin-field-status kin-shimmer-text shimmer text-[12.5px] whitespace-nowrap"
      >
        {t("field.saving")}
      </span>
    );
  if (state.kind === "saved") return <Saved key="saved" leaving={leaving} />;
  return (
    <span
      key="error"
      role="alert"
      data-leaving={leaving || undefined}
      className="kin-swap kin-field-status inline-flex flex-wrap items-center gap-x-2 text-[12px] text-danger-text"
    >
      {t("field.failed", { message: state.message })}{" "}
      <button type="button" onClick={() => void retry()} className="font-semibold underline underline-offset-2">
        {t("field.tryAgain")}
      </button>
    </span>
  );
}

/** A titled card. `note` is the line under the card. `id` makes it a row of the model: a search lights up its words. */
export function SettingsCard({
  id,
  title,
  hint,
  note,
  children,
}: {
  id?: string;
  title?: string;
  hint?: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  const { query, hits } = useContext(SettingsView);
  const hit = !!id && !!query && !!hits?.has(id);
  return (
    <section
      aria-label={title}
      data-setting={id}
      data-match={hit || undefined}
      className={clsx("kf-section", hit && "rounded-[22px] bg-bot-bg p-2.5 -m-2.5 mb-[22px]")}
    >
      {title && (
        <SectionHead
          title={<Highlight text={title} query={hit ? query : null} />}
          hint={hint && <Highlight text={hint} query={hit ? query : null} />}
        />
      )}
      <div className="kf-rows settings-card">{children}</div>
      {note && <p className="kf-section-note">{note}</p>}
    </section>
  );
}

/** Whether the page is searching and this row matches: a control that isn't a `Setting` marks itself with it. */
export function useRowMatch(id: string) {
  const { query, hits } = useContext(SettingsView);
  return !!query && !!hits?.has(id);
}

function useRow(id: string) {
  const entry = entryOf(id);
  const { query, hits } = useContext(SettingsView);
  return { entry, query, hit: !!query && !!hits?.has(id) };
}

/**
 * One setting: its label and helper on the left, the control and its save state on the right. `stack` puts the control
 * under the text, across the card (the colour tiles). The error text drops below, where it has room.
 */
export function Setting({
  id,
  field,
  stack,
  detail,
  children,
}: {
  id: string;
  field?: Pick<FieldSave, "state" | "retry">;
  stack?: boolean;
  /** What the row says now, in place of its helper (#298: the microphone in use). A search still reads the helper. */
  detail?: ReactNode;
  children?: ReactNode;
}) {
  const { entry, query, hit } = useRow(id);
  const failed = field?.state.kind === "error" ? field.state.message : null;
  const Icon = ROW_ICON[id];
  const words = hit ? query : null;
  return (
    <div
      data-setting={id}
      data-match={hit || undefined}
      data-stack={stack ? "" : undefined}
      className="kin-set-row kf-row"
    >
      <div className="kf-row-main">
        {Icon && (
          <Tile>
            <Icon size={19} />
          </Tile>
        )}
        <div className="kf-row-copy">
          <div className="kf-row-title">
            <Highlight text={entry.label} query={words} />
            {entry.tag && (
              <span data-setting-tag data-tone="warn" className="kin-tag kf-chip h-5 px-1.5 text-[11px]">
                <Highlight text={entry.tag} query={words} />
              </span>
            )}
          </div>
          {entry.caution && (
            <div className="kf-row-detail" data-tone="warn">
              <Highlight text={entry.caution} query={words} />
            </div>
          )}
          {failed ? (
            <div key="failed" role="alert" className="kf-row-detail kin-swap" data-tone="danger">
              {t("field.failed", { message: failed })}
            </div>
          ) : detail && !words ? (
            <div className="kf-row-detail">{detail}</div>
          ) : (
            <Helper text={entry.helper} query={words} />
          )}
        </div>
      </div>
      {(children !== undefined || failed) && (
        <div className={clsx("kf-row-end", stack && "w-full flex-wrap justify-start")}>
          {field && failed && (
            <Pill variant="soft" className="kin-swap" onClick={() => void field.retry()}>
              {t("field.tryAgain")}
            </Pill>
          )}
          {field && !failed && (
            <div className="kf-row-status">
              <FieldStatus field={field} />
            </div>
          )}
          {children}
        </div>
      )}
    </div>
  );
}

/** What a setting does. One that needs a paragraph shows its first lines and "Show all"; a search that lands on it opens it. */
function Helper({ text, query }: { text: string; query: string | null }) {
  const long = text.length > 320;
  const [open, setOpen] = useState(false);
  const all = open || !!query;
  return (
    <div className="kf-row-detail">
      <div className={long ? "kin-long" : undefined} data-short={long && !all ? "" : undefined}>
        <Highlight text={text} query={query} />
      </div>
      {long && !query && (
        <button type="button" aria-expanded={open} className="kin-long-more" onClick={() => setOpen(!open)}>
          {t(open ? "settings.lessText" : "settings.moreText")}
        </button>
      )}
    </div>
  );
}

/** Anything on a page that a search can point at: it carries the row's id and lights up when the row matches. */
export function Target({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const hit = useRowMatch(id);
  return (
    <div
      role="group"
      aria-label={entryOf(id).label}
      data-setting={id}
      data-match={hit || undefined}
      className={clsx(hit && "rounded-[22px] bg-bot-bg p-2.5 -m-2.5", className)}
    >
      {children}
    </div>
  );
}

/** A row that is one button across the card (make a bot, open Skills). */
export function ActionRow({
  id,
  icon,
  onClick,
  "aria-label": ariaLabel,
}: {
  id: string;
  icon: ReactNode;
  onClick: () => void;
  "aria-label"?: string;
}) {
  const { entry, query, hit } = useRow(id);
  return (
    <Row
      data-setting={id}
      data-match={hit || undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      lead={<Tile>{icon}</Tile>}
      title={<Highlight text={entry.label} query={hit ? query : null} />}
      detail={<Highlight text={entry.helper} query={hit ? query : null} />}
    />
  );
}

/**
 * A whole Kinbot pane inside a section (the Vault, the MCP servers): its title and helper, then the pane as it is.
 * `bare` leaves out the heading for a pane that has its own: the row's words are searched all the same.
 */
export function SettingBlock({ id, bare, children }: { id: string; bare?: boolean; children: ReactNode }) {
  const { entry, query, hit } = useRow(id);
  return (
    <section
      data-setting={id}
      data-match={hit || undefined}
      aria-label={entry.label}
      className={clsx("kf-section", hit && "rounded-[22px] bg-bot-bg p-3")}
    >
      {!bare && (
        <SectionHead
          title={<Highlight text={entry.label} query={hit ? query : null} />}
          hint={<Highlight text={entry.helper} query={hit ? query : null} />}
        />
      )}
      {children}
    </section>
  );
}

/**
 * What a control shows while its write runs or after it failed: the value the person chose, not the saved one. Cleared
 * when the write lands (the saved value is the same by then) so a change made elsewhere shows through again.
 */
function usePicked<T>(saved: T) {
  const [picked, setPicked] = useState<{ value: T } | null>(null);
  return {
    shown: picked ? picked.value : saved,
    pick: (value: T) => setPicked({ value }),
    clear: () => setPicked(null),
  };
}

export function SelectSetting<T extends string>({
  id,
  label,
  value,
  options,
  save,
  stack,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  save: (value: T) => Promise<unknown>;
  stack?: boolean;
}) {
  const field = useFieldSave();
  const { shown, pick, clear } = usePicked(value);
  const choose = (next: T) => {
    pick(next);
    void field.run(() => save(next)).then((ok) => ok && clear());
  };
  return (
    <Setting id={id} field={field} stack={stack}>
      <Select label={label} value={shown} onChange={choose} options={options} />
    </Setting>
  );
}

/** A row whose control is a few text choices (Bot colour / Neutral): the pick shows at once and saves. */
export function SegmentedSetting<T extends string>({
  id,
  label,
  value,
  options,
  save,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  save: (value: T) => Promise<unknown>;
}) {
  const field = useFieldSave();
  const { shown, pick, clear } = usePicked(value);
  return (
    <Setting id={id} field={field}>
      <Segmented
        label={label}
        value={shown}
        options={options}
        onChange={(next) => {
          pick(next);
          void field.run(() => save(next)).then((ok) => ok && clear());
        }}
      />
    </Setting>
  );
}

export function SwitchSetting({
  id,
  label,
  checked,
  save,
  disabled,
}: {
  id: string;
  label: string;
  checked: boolean;
  save: (on: boolean) => Promise<unknown>;
  disabled?: boolean;
}) {
  const field = useFieldSave();
  const { shown, pick, clear } = usePicked(checked);
  return (
    <Setting id={id} field={field}>
      <Switch
        checked={shown}
        label={label}
        disabled={disabled}
        onChange={(on) => {
          pick(on);
          void field.run(() => save(on)).then((ok) => ok && clear());
        }}
      />
    </Setting>
  );
}

/**
 * A text field that saves when it loses focus or on Enter, never on a keystroke. Escape puts the saved text back. A save
 * that fails keeps what was typed, with Try again beside it; a value `check` refuses is not saved and says why.
 */
export function TextSetting({
  id,
  label,
  value,
  save,
  check,
  placeholder,
  type = "text",
  multiline,
  className,
  extra,
}: {
  id: string;
  label: string;
  value: string;
  save: (value: string) => Promise<unknown>;
  check?: (value: string) => string | null;
  placeholder?: string;
  type?: "text" | "url" | "password";
  multiline?: boolean;
  className?: string;
  /** Something that goes with the field, under it (a button that clears it). */
  extra?: ReactNode;
}) {
  const field = useFieldSave();
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState<string | null>(null);
  const settled = useRef(value);
  // A change from elsewhere shows through, unless the person is in the middle of typing something else.
  useEffect(() => {
    setDraft((current) => (current === settled.current ? value : current));
    settled.current = value;
  }, [value]);
  const commit = () => {
    const next = draft.trim();
    if (next === value && field.state.kind !== "error") return setDraft(next);
    const problem = check?.(next) ?? null;
    setInvalid(problem);
    if (problem) return;
    setDraft(next);
    void field.run(() => save(next));
  };
  const props = {
    "aria-label": label,
    "aria-invalid": invalid ? true : undefined,
    value: draft,
    placeholder,
    onChange: (event: { target: { value: string } }) => {
      setDraft(event.target.value);
      setInvalid(null);
    },
    onBlur: commit,
    // i18n-ok: a class name
    className: clsx("settings-input", invalid && "border-danger-text!", className ?? "w-48"),
  };
  return (
    <Setting id={id} field={field}>
      <div className="flex min-w-0 max-w-full flex-col items-end gap-1">
        {multiline ? (
          <textarea
            {...props}
            rows={3}
            className={clsx(props.className, "h-auto resize-y py-2")}
            onKeyDown={(event) => {
              if (event.key === "Escape") setDraft(value);
            }}
          />
        ) : (
          <input
            {...props}
            type={type}
            autoComplete="off"
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                event.stopPropagation();
                setDraft(value);
                setInvalid(null);
              }
            }}
          />
        )}
        {invalid && (
          <span role="alert" className="text-[12px] text-danger-text">
            {t("field.invalid", { problem: invalid })}
          </span>
        )}
        {extra}
      </div>
    </Setting>
  );
}

export type { FieldState };
