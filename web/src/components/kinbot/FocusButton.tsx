// Focus, in the head of a room, of an open topic and of a chat: the conversation alone in the window (lib/kinbot/focusView.ts). Lit
// while it is on. A phone has none.
import { clsx } from "clsx";
import { Maximize2Icon } from "../../icons";
import { t } from "../../lib/i18n";
import { setFocusView, useFocusView } from "../../lib/kinbot/focusView";
import { shortcutLabel } from "../../lib/kinbot/searchActions";
import { useNarrow } from "../../lib/kinbot/useNarrow";

export function FocusButton({ beside = false, className }: { beside?: boolean; className?: string }) {
  const on = !!useFocusView();
  if (useNarrow()) return null;
  const label = t(on ? "focus.leave" : "focus.enter");
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={`${label} (${shortcutLabel("⇧F")})`}
      aria-keyshortcuts="Meta+Shift+F Control+Shift+F"
      onClick={() => setFocusView(on ? null : beside ? "beside" : "whole")}
      className={clsx("kin-focus-btn kin-head-btn", className)}
    >
      <Maximize2Icon size={16} aria-hidden="true" />
    </button>
  );
}
