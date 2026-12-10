// (#204) The pieces of a card the person fills in: a Choice and its Options, a Toggle, a text field. They are real inputs
// (radio, checkbox, text) under a drawn face, so the keyboard, the groups and the screen reader work as they do anywhere,
// and each holds its value in the card's context until a button sends it. There is no password input in this file or in
// the catalog: a bot asks for a secret with `request_secret`, which Kinbot draws itself.
import { clsx } from "clsx";
import { createContext, useContext, useId, type ReactNode } from "react";
import { CircleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import type { UiFieldProblem } from "../../../../shared/ui-answer.mts";
import { Checkbox } from "./Checkbox";
import { DrawnCheck } from "./OptionRow";
import { Select } from "./Select";
import { uiIcon } from "./uiIcons";
import { useUiCard } from "./uiContext";

type P = Record<string, any>;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const LAYOUTS = ["rows", "cards", "chips", "days", "segmented", "select"] as const;
type Layout = (typeof LAYOUTS)[number];

type ChoiceContext = {
  name: string;
  multiple: boolean;
  layout: Layout;
  groups: Map<string, string | undefined>;
  legend: string;
};
const ChoiceCtx = createContext<ChoiceContext | null>(null);

const problemText: Record<UiFieldProblem, () => string> = {
  required: () => t("ui.field.required"),
  email: () => t("ui.field.email"),
  number: () => t("ui.field.number"),
  tooLong: () => t("ui.field.tooLong"),
};

/** The line under a field that says what is wrong with it, with the field's own colour; the field points at it. */
function FieldError({ id, name }: { id: string; name: string }) {
  const { problems, showProblems } = useUiCard();
  const problem = problems[name];
  if (!problem || !showProblems) return null;
  return (
    <p id={id} className="uic-error" role="alert">
      <CircleAlertIcon size={13} aria-hidden="true" />
      {problemText[problem]()}
    </p>
  );
}

export type ChoiceOption = { key: string; props: P };

export function UiChoice({ props, children, options }: { props: P; children?: ReactNode; options: ChoiceOption[] }) {
  const card = useUiCard();
  const name = str(props.name);
  const layout = (LAYOUTS as readonly string[]).includes(props.layout) ? (props.layout as Layout) : "rows";
  const multiple = props.multiple === true;
  const legendId = useId();
  const errorId = `${legendId}-error`;
  const invalid = !!card.problems[name] && card.showProblems;
  const groups = new Map(
    options.map(
      (option) => [option.key, typeof option.props.group === "string" ? option.props.group : undefined] as const,
    ),
  );
  const legend = str(props.label) || (multiple ? t("ui.choice.many") : t("ui.choice.one"));
  return (
    <ChoiceCtx.Provider value={{ name, multiple, layout, groups, legend }}>
      <fieldset
        className="uic-choice"
        data-layout={layout}
        data-invalid={invalid ? "" : undefined}
        aria-describedby={invalid ? errorId : undefined}
        disabled={card.locked}
      >
        <legend id={legendId} className={props.label ? "uic-field-label" : "sr-only"}>
          {legend}
        </legend>
        {layout === "select" ? (
          <ChoiceSelect options={options} describedBy={invalid ? errorId : undefined} labelledBy={legendId} />
        ) : (
          <div className="uic-options">{children}</div>
        )}
        <FieldError id={errorId} name={name} />
      </fieldset>
    </ChoiceCtx.Provider>
  );
}

function ChoiceSelect({
  options,
  describedBy,
  labelledBy,
}: {
  options: ChoiceOption[];
  describedBy?: string;
  labelledBy: string;
}) {
  const card = useUiCard();
  const choice = useContext(ChoiceCtx)!;
  const items = options.map(({ props }) => ({
    value: str(props.value),
    label: str(props.label),
    disabled: props.disabled === true,
  }));
  const value = card.values[choice.name];
  return (
    <Select
      value={typeof value === "string" ? value : ""}
      options={items}
      placeholder={t("ui.select")}
      disabled={card.locked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      invalid={!!card.problems[choice.name] && card.showProblems}
      onChange={(next) => card.setValue(choice.name, next)}
      className="uic-select"
    />
  );
}

export function UiOption({ props, children, elementKey }: { props: P; children?: ReactNode; elementKey: string }) {
  const card = useUiCard();
  const choice = useContext(ChoiceCtx);
  if (!choice || choice.layout === "select") return null;
  const value = str(props.value);
  const current = card.values[choice.name];
  const selected = choice.multiple ? Array.isArray(current) && current.includes(value) : current === value;
  const disabled = card.locked || props.disabled === true;
  const group = choice.groups.get(elementKey);
  const order = [...choice.groups.keys()];
  const first = group !== undefined && group !== choice.groups.get(order[order.indexOf(elementKey) - 1] ?? "");
  const toggle = () => {
    if (disabled || !card.armed()) return;
    if (!choice.multiple) return card.setValue(choice.name, value);
    const list = Array.isArray(current) ? current : [];
    card.setValue(choice.name, selected ? list.filter((entry) => entry !== value) : [...list, value]);
  };
  const dots = Math.min(3, Math.max(0, Math.round(typeof props.dots === "number" ? props.dots : 0)));
  const label = str(props.label);
  const layout = choice.layout;
  return (
    <>
      {layout === "chips" && first && <p className="uic-chip-group">{group}</p>}
      <label
        className="uic-option"
        data-layout={layout}
        data-compact={layout === "cards" && (props.description || props.trailing) ? "" : undefined}
        data-body={layout === "cards" && children ? "" : undefined}
        data-selected={selected ? "" : undefined}
        data-disabled={disabled ? "" : undefined}
        data-frozen={card.frozen ? "" : undefined}
      >
        <input
          type={choice.multiple ? "checkbox" : "radio"}
          name={`${choice.name}`}
          value={value}
          checked={selected}
          disabled={disabled}
          onChange={toggle}
          onClick={(event) => {
            if (!card.armed()) event.preventDefault();
          }}
          aria-describedby={undefined}
        />
        {layout === "days" ? (
          <>
            {props.description && <span className="uic-day-name">{str(props.description)}</span>}
            <span className="uic-day-number">{label}</span>
            <span className="uic-dots" aria-hidden="true">
              {Array.from({ length: dots }, (_, index) => (
                <i key={index} />
              ))}
            </span>
            <span className="sr-only">{t("ui.choice.openings", { count: dots })}</span>
          </>
        ) : layout === "chips" || layout === "segmented" ? (
          <>
            {selected && <DrawnCheck size={12} className="uic-chip-check" />}
            <span>{label}</span>
          </>
        ) : (
          <>
            {layout === "rows" && (
              <span className="uic-option-lead" aria-hidden="true">
                {uiIcon(props.icon, 16)}
              </span>
            )}
            <span className="uic-option-copy">
              <span className="uic-option-head">
                <span className="uic-option-title">{label}</span>
                {props.badge && (
                  <span className="rich-chip uic-badge" data-tone="accent">
                    {str(props.badge)}
                  </span>
                )}
              </span>
              {props.description && <span className="uic-option-desc">{str(props.description)}</span>}
              {layout === "cards" && children && <span className="uic-option-body">{children}</span>}
            </span>
            {props.trailing && <span className="uic-option-price">{str(props.trailing)}</span>}
            <span className="uic-mark" data-box={choice.multiple ? "" : undefined} aria-hidden="true">
              {selected && <DrawnCheck size={choice.multiple ? 14 : 13} />}
            </span>
          </>
        )}
      </label>
    </>
  );
}

export function UiToggle({ props }: { props: P }) {
  const card = useUiCard();
  const name = str(props.name);
  const id = useId();
  const on = card.values[name] === true;
  const asCheckbox = props.style === "checkbox";
  const change = (next: boolean) => {
    if (card.locked || !card.armed()) return;
    card.setValue(name, next);
  };
  return (
    <label className={clsx("uic-toggle", asCheckbox && "uic-toggle-check")} data-locked={card.locked ? "" : undefined}>
      {!asCheckbox && props.icon && <span className="uic-toggle-icon">{uiIcon(props.icon, 16)}</span>}
      <span className="uic-toggle-copy" id={id}>
        <span className="uic-toggle-label">{str(props.label)}</span>
        {props.description && <span className="uic-option-desc">{str(props.description)}</span>}
      </span>
      {asCheckbox ? (
        <Checkbox
          checked={on}
          disabled={card.locked}
          onChange={(event) => change(event.target.checked)}
          aria-labelledby={id}
        />
      ) : (
        <span className="uic-switch" data-on={on ? "" : undefined}>
          <input
            type="checkbox"
            role="switch"
            checked={on}
            disabled={card.locked}
            onChange={(event) => change(event.target.checked)}
            aria-labelledby={id}
          />
          <i aria-hidden="true" />
        </span>
      )}
    </label>
  );
}

export function UiTextField({ props }: { props: P }) {
  const card = useUiCard();
  const name = str(props.name);
  const id = useId();
  const errorId = `${id}-error`;
  const value = typeof card.values[name] === "string" ? (card.values[name] as string) : "";
  const kind = props.kind === "email" || props.kind === "number" || props.kind === "multiline" ? props.kind : "text";
  const maxLength = typeof props.maxLength === "number" ? props.maxLength : 200;
  const invalid = !!card.problems[name] && card.showProblems;
  const common = {
    id,
    value,
    placeholder: str(props.placeholder) || undefined,
    disabled: card.locked,
    readOnly: card.frozen,
    maxLength: maxLength + 40, // the field says "too long" instead of silently cutting what a person pasted
    autoComplete: "off",
    "aria-invalid": invalid || undefined,
    "aria-describedby": invalid ? errorId : undefined,
    "aria-required": props.required === true || undefined,
    onChange: (event: { target: { value: string } }) => card.setValue(name, event.target.value),
  };
  return (
    <div className="uic-field">
      <label htmlFor={id} className="uic-field-label">
        {str(props.label)}
      </label>
      <div className="rich-field" data-invalid={invalid ? "" : undefined}>
        {kind === "multiline" ? (
          <textarea {...common} rows={3} />
        ) : (
          <input
            {...common}
            type={kind === "email" ? "email" : "text"}
            inputMode={kind === "number" ? "decimal" : kind === "email" ? "email" : "text"}
            data-uic-field={name}
          />
        )}
      </div>
      <FieldError id={errorId} name={name} />
    </div>
  );
}
