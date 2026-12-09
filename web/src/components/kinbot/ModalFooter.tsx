// The one footer every dialog uses (boards "07 · Modal · …", "Give full access", "Delete forever"): a bar with a hairline above
// it and padding around it, the actions on the right, and an optional note on the left. It is the class `kin-modal-foot`
// (foundations.css, "Modal shell"), so the footers still drawn by hand keep working; new ones use this.
import { clsx } from "clsx";
import type { CSSProperties, ReactNode } from "react";

export function ModalFooter({
  note,
  children,
  className,
  style,
}: {
  /** What belongs on the left: a reassurance, a link, a warning. It takes the free space. */
  note?: ReactNode;
  /** The actions, right-aligned in the order given. */
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div className={clsx("kin-modal-foot", className)} style={style}>
      {note !== undefined && note !== null && <div className="kin-modal-foot-note">{note}</div>}
      {children}
    </div>
  );
}
