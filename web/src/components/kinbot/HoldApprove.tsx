// (#301) The approve button of every approval but a file's (Pencil section 42, frame 05 and state sheet 5).
// On a touch screen it says "Hold to approve" and fills from the left while the finger stays (~0.6 s), with a buzz where the
// device has one; letting go early empties it and says "Hold until it fills". The keyboard, a mouse and a screen reader approve
// at once (lib/kinbot/holdToApprove.ts). The bot's face in the card's header reacts while it fills (ApprovalFrame).
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { HandIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useCoarsePointer, useHold, type HoldPhase } from "../../lib/kinbot/holdToApprove";

export function HoldApprove({
  label,
  disabled,
  busy,
  className,
  approve,
  onPhase,
  decision,
}: {
  /** What the button holds where a tap is enough (a mouse, the keyboard): the same as any approval's ("Approve and run", ↵). */
  label: ReactNode;
  disabled: boolean;
  /** The answer is on its way: what the button holds meanwhile, at the same size. */
  busy?: ReactNode;
  className?: string;
  approve: () => void;
  onPhase?: (phase: HoldPhase) => void;
  decision: string;
}) {
  const coarse = useCoarsePointer();
  const { phase, tooShort, handlers } = useHold({ enabled: true, disabled, approve, onPhase });
  // A mouse at rest sees the button every approval has; a finger (or any hold under way, a touch screen laptop's) sees the hold.
  const words = phase === "done" ? t("hold.done") : phase === "holding" ? t("hold.holding") : t("hold.label");
  const content =
    busy ??
    (coarse || phase !== "idle" ? (
      <>
        <HandIcon size={16} aria-hidden="true" />
        {words}
      </>
    ) : (
      label
    ));
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-busy={busy ? true : undefined}
        data-decision={decision}
        data-role="yes"
        data-hold={phase}
        data-hold-touch={coarse ? "" : undefined}
        data-too-short={tooShort ? "" : undefined}
        className={clsx(className, "kin-hold")}
        {...handlers}
      >
        <span className="kin-hold-label">{content}</span>
        {/* The fill carries the same words in the ink colour, clipped to how far it got, so they read on both halves. At rest it
            is empty: hidden by its clip anyway, and the button's name stays its words once */}
        <span className="kin-hold-fill" aria-hidden="true">
          {phase !== "idle" && <span className="kin-hold-label">{content}</span>}
        </span>
      </button>
      {tooShort && (
        <span role="status" className="kin-hold-hint">
          {t("hold.tooShort")}
        </span>
      )}
    </>
  );
}
