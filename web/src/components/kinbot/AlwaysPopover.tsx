// The menu under "Always for Atlas" ("04 · Needs you · Always menu"): each choice is two lines with an icon, its
// title above what it does, and it opens right-aligned under the button. Full access is amber. AccessLevel.tsx builds
// the choices; this file only draws and places them.
import { pageRect, pageWindow } from "../../lib/kinbot/pageUnits";
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTopLayer } from "../../lib/kinbot/useTopLayer";

export type AlwaysChoice = {
  label: string;
  detail: string;
  icon: ReactNode;
  /** Full access: the amber choice. */
  warn?: boolean;
  /** Off, and `detail` says why (Full access, for someone who isn't the server's owner). */
  disabled?: boolean;
  onSelect: () => void;
};

export function AlwaysPopover({
  choices,
  anchor: button,
  onClose,
}: {
  choices: AlwaysChoice[];
  /** The button's box: the menu's right edge lines up with it, below. */
  anchor: DOMRect;
  onClose: () => void;
}) {
  const [anchor] = useState(() => pageRect(button));
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: anchor.right, top: anchor.bottom + 6 });
  useTopLayer(box);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const left = Math.max(8, Math.min(anchor.right - el.offsetWidth, pageWindow().width - el.offsetWidth - 8));
    const below = anchor.bottom + 6;
    // On a phone the button sits at the screen's bottom: open above it when there's no room below.
    const top =
      below + el.offsetHeight > pageWindow().height - 8 ? Math.max(8, anchor.top - 6 - el.offsetHeight) : below;
    setPlace({ left, top });
  }, [anchor]);
  useEffect(() => {
    const outside = (event: PointerEvent) =>
      !(event.target instanceof Element && event.target.closest("[data-always-menu]")) && onClose();
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", key, true);
    box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);
  return (
    <div
      ref={box}
      data-always-menu=""
      role="menu"
      aria-label={t("approval.always")}
      style={place}
      className="app-menu pop-in fixed z-[60] max-h-[calc(var(--screen-h)-16px)] overflow-y-auto w-[min(340px,calc(var(--screen-w)-16px))] rounded-xl border border-line bg-elevated p-1 shadow-[var(--shadow-pop)]"
    >
      {choices.map((choice, index) => (
        <div key={choice.label}>
          {index === choices.length - 1 && choices.length > 1 && (
            <div className="mx-2 my-1 h-px bg-line" aria-hidden="true" />
          )}
          <button
            type="button"
            role="menuitem"
            disabled={choice.disabled}
            aria-disabled={choice.disabled || undefined}
            onClick={() => {
              if (choice.disabled) return;
              onClose();
              choice.onSelect();
            }}
            className="app-menu-item flex min-h-12 w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-55 disabled:hover:bg-transparent"
          >
            <span
              aria-hidden="true"
              className={clsx(
                "mt-0.5 grid size-4 shrink-0 place-items-center",
                choice.warn ? "text-warn-text" : "text-muted",
              )}
            >
              {choice.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={clsx("block text-[13px] leading-5 font-medium", choice.warn ? "text-warn-text" : "text-fg")}
              >
                {choice.label}
              </span>
              <span className="block text-[12px] leading-[17px] text-muted">{choice.detail}</span>
            </span>
          </button>
        </div>
      ))}
    </div>
  );
}
