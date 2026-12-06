// fork: the time zone's note as a hint (Home's Today's routines, the Routines page): an info mark with the note as its
// tooltip and accessible name, so the page's body keeps its room for the routines themselves.
import { Info } from "lucide-react";

export function ZoneHint({ note }: { note: string }) {
  return (
    <span
      data-zone
      role="img"
      tabIndex={0}
      title={note}
      aria-label={note}
      className="grid size-6 shrink-0 place-items-center rounded-md text-text-subtle hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
    >
      <Info size={14} aria-hidden="true" />
    </span>
  );
}
