// The time zone's note as a hint (Home's Today's routines, the Routines page): an info mark whose note opens in a
// small tooltip on hover, focus or a tap, so the page's body keeps its room for the routines themselves. The note is
// also the mark's accessible name.
import { InfoIcon } from "../../icons";
import { useEffect, useId, useRef, useState } from "react";

export function ZoneHint({ note }: { note: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const tip = useId();
  // A tap anywhere else closes it (a touch screen has no hover to leave).
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  return (
    <span ref={root} className="relative inline-grid shrink-0">
      <button
        type="button"
        data-zone
        aria-label={note}
        aria-describedby={open ? tip : undefined}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onPointerEnter={(event) => event.pointerType === "mouse" && setOpen(true)}
        onPointerLeave={(event) => event.pointerType === "mouse" && setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
        className="grid size-6 place-items-center rounded-md text-text-subtle hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus max-sm:size-11"
      >
        <InfoIcon size={14} aria-hidden="true" />
      </button>
      {open && (
        <span
          id={tip}
          role="tooltip"
          className="kin-zone-tip pointer-events-none absolute top-full right-0 z-30 mt-1.5 w-max max-w-[260px] rounded-lg border border-line bg-card px-2.5 py-1.5 text-[12px] leading-4 font-normal whitespace-normal text-fg shadow-lg"
        >
          {note}
        </span>
      )}
    </span>
  );
}
