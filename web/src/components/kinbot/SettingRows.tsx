// The pieces every Settings section is made of (delivery 8): a card of rows, a row (label, helper, control on the
// right, its save state beside the control), a text field that saves on blur or Enter, a select and a switch that save
// on change. The label and helper of a row come from `lib/kinbot/settingsModel.ts`, so the page says what search reads.
import { clsx } from "clsx";
import { ChevronRightIcon } from "../../icons";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { SECTIONS, type SettingRow } from "../../lib/kinbot/settingsModel";
import type { FieldState } from "../../lib/kinbot/fieldSave";
import { Switch } from "../ui";
import { Select } from "../SettingsParts";
import { Highlight } from "./Highlight";
import { IconTile, Segmented } from "./SettingsKit";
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
        className="kin-swap kin-field-status text-[11.5px] whitespace-nowrap text-text-subtle"
      >
        {t("field.saving")}
      </span>
    );
  if (state.kind === "saved")
    return (
      <span
        key="saved"
        role="status"
        data-leaving={leaving || undefined}
        className="kin-swap kin-field-status inline-flex items-center gap-1 text-[11.5px] whitespace-nowrap text-success-text"
      >
        <span aria-hidden="true" className="kin-count">
          ✓
        </span>{" "}
        {t("field.saved")}
      </span>
    );
  return (
    <span
      key="error"
      role="alert"
      data-leaving={leaving || undefined}
      className="kin-swap kin-field-status inline-flex flex-wrap items-center gap-x-2 text-[12px] text-danger-text"
    >
      {t("field.failed", { message: state.message })}{" "}
      <button type="button" onClick={() => void retry()} className="font-medium underline underline-offset-2">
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
      className={clsx("mb-7", hit && "rounded-[16px] bg-bot-bg p-2.5 -m-2.5 mb-[18px]")}
    >
      {title && (
        <div className="mb-2 pl-1">
          <h3 className="text-[15.5px] leading-6 font-semibold">
            <Highlight text={title} query={hit ? query : null} />
          </h3>
          {hint && (
            <p className="mt-0.5 text-[12.5px] text-text-subtle">
              <Highlight text={hint} query={hit ? query : null} />
            </p>
          )}
        </div>
      )}
      <div className="settings-card overflow-hidden rounded-[16px]">{children}</div>
      {note && <p className="mt-2 pl-1 text-[12.5px] leading-5 text-text-subtle">{note}</p>}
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
  children,
}: {
  id: string;
  field?: Pick<FieldSave, "state" | "retry">;
  stack?: boolean;
  children?: ReactNode;
}) {
  const { entry, query, hit } = useRow(id);
  const failed = field?.state.kind === "error";
  const Icon = ROW_ICON[id];
  return (
    <div
      data-setting={id}
      data-match={hit || undefined}
      className={clsx(
        "kin-set-row flex gap-x-4 gap-y-2 border-b border-line px-4 py-3.5 last:border-b-0",
        stack ? "flex-col" : "flex-wrap items-center",
        hit && "bg-bot-bg",
      )}
    >
      <div className="flex min-w-0 flex-1 basis-[200px] items-center gap-3.5">
        {Icon && (
          <IconTile>
            <Icon size={18} />
          </IconTile>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] leading-5 font-medium">
            <Highlight text={entry.label} query={hit ? query : null} />
            {entry.tag && (
              <span
                data-setting-tag
                className="kin-tag inline-flex shrink-0 items-center rounded-full bg-warn-bg px-2 py-0.5 text-[11px] font-medium text-warn-text"
              >
                <Highlight text={entry.tag} query={hit ? query : null} />
              </span>
            )}
          </div>
          {entry.caution && (
            <div className="mt-0.5 text-[12.5px] leading-[18px] text-warn-text">
              <Highlight text={entry.caution} query={hit ? query : null} />
            </div>
          )}
          <div className="mt-0.5 text-[12.5px] leading-[18px] text-text-subtle">
            <Highlight text={entry.helper} query={hit ? query : null} />
          </div>
          {failed && field && (
            <div className="mt-1.5">
              <FieldStatus field={field} />
            </div>
          )}
        </div>
      </div>
      {children !== undefined && (
        <div className={clsx("flex min-w-0 max-w-full items-center gap-3", stack ? "w-full" : "shrink-0")}>
          {field && !failed && <FieldStatus field={field} />}
          {children}
        </div>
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
      className={clsx(hit && "rounded-[16px] bg-bot-bg p-2.5 -m-2.5", className)}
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
    <button
      type="button"
      data-setting={id}
      data-match={hit || undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-3 border-b border-line px-4 py-3.5 text-left last:border-b-0 hover:bg-hover",
        hit && "bg-bot-bg",
      )}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-fill-2">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-medium">
          <Highlight text={entry.label} query={hit ? query : null} />
        </span>
        <span className="mt-0.5 block text-[12.5px] leading-[18px] text-text-subtle">
          <Highlight text={entry.helper} query={hit ? query : null} />
        </span>
      </span>
      <ChevronRightIcon size={18} className="shrink-0 text-text-subtle" />
    </button>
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
      className={clsx("mb-7", hit && "rounded-[16px] bg-bot-bg p-3")}
    >
      {!bare && (
        <div className="mb-2 pl-1">
          <h3 className="text-[15.5px] leading-6 font-semibold">
            <Highlight text={entry.label} query={hit ? query : null} />
          </h3>
          <p className="mt-0.5 text-[12.5px] text-text-subtle">
            <Highlight text={entry.helper} query={hit ? query : null} />
          </p>
        </div>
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
