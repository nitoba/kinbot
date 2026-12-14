// "“Choose a monitor” archived · Undo" ("Archived + Undo", frame hyeWA): the toast the phone sheet shows after a chat is
// archived, with a ring that runs down the time left to undo it. It sits in a status region that is always on the sheet, so a
// screen reader hears the message when it arrives. When the time is up, or the sheet closes, the archive stands.
import { ArchiveIcon } from "../../icons";
import { useEffect, useRef, type ReactNode } from "react";
import { t } from "../../lib/i18n";

/** How long Undo stays: long enough to read it and reach for it, short enough not to hang over the list. */
export const UNDO_MS = 7000;

export function SheetUndo({
  message,
  onUndo,
  onExpire,
  ms = UNDO_MS,
  icon = <ArchiveIcon size={16} aria-hidden="true" className="shrink-0 text-muted" />,
}: {
  message: string;
  /** What was done, as an icon: archived unless told otherwise. */
  icon?: ReactNode;
  onUndo: () => void;
  onExpire: () => void;
  ms?: number;
}) {
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => expire.current(), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return (
    <div className="kin-sheet-toast pop-in" key={message}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{message}</span>
      <button type="button" onClick={onUndo} className="kin-sheet-toast-undo">
        {t("words.undo")}
        <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" className="kin-undo-ring">
          <circle cx="10" cy="10" r="8" pathLength="1" style={{ animationDuration: `${ms}ms` }} />
        </svg>
      </button>
    </div>
  );
}
