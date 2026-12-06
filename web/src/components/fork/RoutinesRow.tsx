// fork: the sidebar's way to the Routines page ("Routines Nav" in docs/design), beside All chats.
import { clsx } from "clsx";
import { Clock } from "lucide-react";
import { openRoutines } from "../../store";

export function RoutinesRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  return (
    <button
      type="button"
      onClick={() => openRoutines()}
      aria-label="Routines"
      title={compact ? "Routines" : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "relative flex min-w-0 items-center rounded-[10px] text-left transition-colors",
        compact ? "mt-2 size-[54px] justify-center" : "col-span-full w-full gap-3 px-2",
        !compact && (large ? "py-[9px]" : "py-[7px]"),
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] text-muted",
          !compact && "border border-line",
          large ? "size-11" : "size-9",
        )}
      >
        <Clock size={large ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && <span className="min-w-0 flex-1 text-[13.5px]">Routines</span>}
    </button>
  );
}
