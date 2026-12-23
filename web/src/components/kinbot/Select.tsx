// The app's one choose-from-a-list control, in place of the browser's <select> (whose open list is the
// operating system's, in no theme of ours). A trigger button and a listbox in the same family as the menus and the
// model picker. The trigger is the combobox and keeps the focus (the list follows with aria-activedescendant), so the
// keys work as a <select>'s do: arrows, Home/End, Enter or Space to choose, Escape to close, and typing a few letters
// jumps to the option. Typing on the closed trigger chooses straight away, as the native control does.
//
// A phone gets the same popover, with 44 px rows: the list is short and anchored to the field that asked for it, and a
// bottom sheet on top of a bottom sheet (most dialogs are one there) would bury the field the choice is for.
import { clsx } from "clsx";
import { CheckIcon, ChevronDownIcon } from "../../icons";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Popup } from "./Popup";

export type SelectOption<V extends string = string> = {
  value: V;
  /** What the list shows (and the trigger, unless `text` is given). */
  label: ReactNode;
  /** Plain text for the trigger and for typing ahead; defaults to `label` when that is a string. */
  text?: string;
  /** What typing ahead looks for, when `label` isn't text and the trigger shows it whole. */
  typed?: string;
  disabled?: boolean;
  /** A heading over the first option of each group, when the list has groups. */
  group?: string;
};

const textOf = (option: SelectOption) =>
  option.typed ?? option.text ?? (typeof option.label === "string" ? option.label : option.value);

/** The index a typed prefix lands on, searching on from `from` (the next match after the current one). */
export function typeAheadIndex(options: readonly SelectOption[], typed: string, from: number): number {
  const needle = typed.toLowerCase();
  const count = options.length;
  const single = needle.length > 0 && [...needle].every((character) => character === needle[0]);
  for (let step = single ? 1 : 0; step <= count; step++) {
    const index = (from + step) % count;
    const option = options[index];
    if (
      !option.disabled &&
      textOf(option)
        .toLowerCase()
        .startsWith(single ? needle[0] : needle)
    )
      return index;
  }
  return -1;
}

export function Select<V extends string = string>({
  value,
  onChange,
  options,
  id,
  className,
  popupClassName,
  placeholder,
  disabled,
  invalid,
  centered,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  title,
  ref,
}: {
  value: V;
  onChange: (value: V) => void;
  options: readonly SelectOption<V>[];
  id?: string;
  /** Classes for the trigger: its box, as the old <select>'s `className` was. */
  className?: string;
  popupClassName?: string;
  /** Shown while `value` matches no option. */
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** The text is centred and the chevron sits at the right edge (the New Bot section field). */
  centered?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  title?: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const typed = useRef({ text: "", at: 0 });
  const list = useRef<HTMLDivElement>(null);
  const uid = useId();
  const listId = `${uid}-list`;
  const optionId = (index: number) => `${uid}-opt-${index}`;
  const selected = options.findIndex((option) => option.value === value);
  const current = selected >= 0 ? options[selected] : undefined;

  const enabled = (index: number, step: 1 | -1) => {
    for (let at = index; at >= 0 && at < options.length; at += step) if (!options[at].disabled) return at;
    return -1;
  };
  const show = (from?: number) => {
    if (disabled) return;
    setActive(from ?? (selected >= 0 ? selected : enabled(0, 1)));
    setOpen(true);
  };
  const hide = () => setOpen(false);
  const choose = (index: number) => {
    const option = options[index];
    if (!option || option.disabled) return;
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    if (option.value !== value) onChange(option.value);
  };

  useEffect(() => {
    if (!open || active < 0) return;
    list.current?.querySelector<HTMLElement>(`[id="${uid}-opt-${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, uid]);

  const type = (key: string) => {
    const now = Date.now();
    const text = (now - typed.current.at > 700 ? "" : typed.current.text) + key;
    typed.current = { text, at: now };
    const index = typeAheadIndex(options, text, open ? Math.max(active, 0) : Math.max(selected, 0));
    if (index < 0) return;
    if (open) setActive(index);
    else if (options[index].value !== value) onChange(options[index].value);
  };

  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault();
        show();
      } else if (key.length === 1) {
        event.preventDefault();
        type(key);
      } else if (key === "Home" || key === "End") {
        event.preventDefault();
        const index = key === "Home" ? enabled(0, 1) : enabled(options.length - 1, -1);
        if (index >= 0 && options[index].value !== value) onChange(options[index].value);
      }
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
    } else if (key === "Tab") {
      hide();
    } else if (key === "ArrowDown") {
      event.preventDefault();
      const next = enabled(active + 1, 1);
      if (next >= 0) setActive(next);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      const next = enabled(active - 1, -1);
      if (next >= 0) setActive(next);
    } else if (key === "Home") {
      event.preventDefault();
      setActive(enabled(0, 1));
    } else if (key === "End") {
      event.preventDefault();
      setActive(enabled(options.length - 1, -1));
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      choose(active);
    } else if (key.length === 1) {
      event.preventDefault();
      type(key);
    }
  };

  return (
    <>
      <button
        ref={(node) => {
          trigger.current = node;
          if (typeof ref === "function") ref(node);
          else if (ref) ref.current = node;
        }}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        title={title}
        disabled={disabled}
        data-kin-select
        data-value={value}
        onClick={() => (open ? hide() : show())}
        onKeyDown={keys}
        className={clsx(
          "kin-select flex min-w-0 items-center justify-between gap-2 text-left",
          centered && "relative",
          !current && "text-faint",
          className,
        )}
      >
        <span className={clsx("min-w-0 flex-1 truncate", centered && "text-center")}>
          {current ? (current.text ?? current.label) : (placeholder ?? "")}
        </span>
        <ChevronDownIcon
          size={14}
          aria-hidden="true"
          className={clsx(
            "kin-select-chevron shrink-0 text-muted",
            centered && "absolute top-1/2 right-3 -translate-y-1/2",
          )}
          data-open={open || undefined}
        />
      </button>
      {open && (
        <Popup
          anchor={trigger}
          onClose={hide}
          want={Math.min(options.length * 36 + 12, 280)}
          className={clsx("kin-select-pop", popupClassName)}
        >
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={ariaLabel}
            className="kin-select-list scroll-thin"
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((option, index) => [
              option.group && option.group !== options[index - 1]?.group && (
                <div key={`group:${option.group}`} role="presentation" className="kin-select-group">
                  {option.group}
                </div>
              ),
              <div
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={index === selected}
                aria-disabled={option.disabled || undefined}
                data-value={option.value}
                data-active={index === active || undefined}
                className="kin-select-option"
                onPointerEnter={() => !option.disabled && setActive(index)}
                onClick={() => choose(index)}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {index === selected && <CheckIcon size={14} aria-hidden="true" className="kin-select-check shrink-0" />}
              </div>,
            ])}
          </div>
        </Popup>
      )}
    </>
  );
}
