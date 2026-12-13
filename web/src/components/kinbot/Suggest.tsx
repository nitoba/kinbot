// a text field that suggests values as you type, in place of <input list> + <datalist> (whose suggestion box is
// the browser's, and differs in every browser). The field is still a plain text input that keeps the focus; the
// suggestions are a listbox in the same family as Select's, followed with aria-activedescendant. The arrows move
// through them, Enter takes the marked one (and does nothing else), Escape closes the list. Without a marked
// suggestion Enter reaches the caller's own `onKeyDown`, as in any text field.
import { clsx } from "clsx";
import { useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { Popup } from "./Popup";
import { fold } from "../../../../shared/fold.mts";

/** The suggestions that fit what is typed: those containing it, any case, never the exact text already there. */
export function matchSuggestions(suggestions: readonly string[], typed: string): string[] {
  const needle = fold(typed.trim());
  return suggestions.filter((entry) => fold(entry) !== needle && fold(entry).includes(needle));
}

export function Suggest({
  value,
  onValue,
  suggestions,
  onKeyDown,
  onFocus,
  onBlur,
  className,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "list" | "type"> & {
  value: string;
  /** The field's new text: typed, or taken from a suggestion. */
  onValue: (value: string) => void;
  suggestions: readonly string[];
}) {
  const field = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const uid = useId();
  const shown = matchSuggestions(suggestions, value);
  const listed = open && shown.length > 0;
  const pick = (entry: string) => {
    onValue(entry);
    setOpen(false);
    setActive(-1);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (listed && event.key === "ArrowDown") {
      event.preventDefault();
      setActive((at) => (at + 1) % shown.length);
    } else if (listed && event.key === "ArrowUp") {
      event.preventDefault();
      setActive((at) => (at <= 0 ? shown.length - 1 : at - 1));
    } else if (!open && event.key === "ArrowDown" && shown.length > 0) {
      event.preventDefault();
      setOpen(true);
    } else if (listed && event.key === "Enter" && active >= 0) {
      event.preventDefault();
      pick(shown[active]);
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else onKeyDown?.(event);
  };
  return (
    <>
      <input
        {...input}
        ref={field}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listed}
        aria-controls={listed ? `${uid}-list` : undefined}
        aria-activedescendant={listed && active >= 0 ? `${uid}-${active}` : undefined}
        autoComplete="off"
        value={value}
        className={className}
        onChange={(event) => {
          onValue(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={(event) => {
          setOpen(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          setActive(-1);
          onBlur?.(event);
        }}
        onKeyDown={keys}
      />
      {listed && (
        <Popup
          anchor={field}
          onClose={() => setOpen(false)}
          want={Math.min(shown.length * 36 + 12, 220)}
          className="kin-select-pop"
        >
          <div
            id={`${uid}-list`}
            role="listbox"
            aria-label={input["aria-label"]}
            className="kin-select-list scroll-thin"
            onMouseDown={(event) => event.preventDefault()}
          >
            {shown.map((entry, index) => (
              <div
                key={entry}
                id={`${uid}-${index}`}
                role="option"
                aria-selected={index === active}
                data-active={index === active || undefined}
                className={clsx("kin-select-option")}
                onPointerEnter={() => setActive(index)}
                onClick={() => pick(entry)}
              >
                <span className="min-w-0 flex-1 truncate">{entry}</span>
              </div>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
}
