// The one main button of a composer, always in its place: a quiet arrow with nothing to send, lit in the bot's colour when
// there is, and Stop while the bot works and the field is empty.
import { useEffect, useRef, type CSSProperties } from "react";
import { ArrowUpIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { reducedMotion } from "../../../lib/kinbot/faceMotion";
import { IconButton } from "../../ui";

export function ComposerSend({
  stop,
  ready,
  disabled,
  busy = false,
  answer = false,
  style,
  label = t("words.send"),
  title = label,
  sends,
  onSend,
  onStop,
  stopDisabled = false,
}: {
  /** The bot works and there is nothing to send: the button stops it. */
  stop: boolean;
  /** There is something to send (it may still be going up). */
  ready: boolean;
  disabled: boolean;
  busy?: boolean;
  /** What it sends is the answer to a question: it wears the asking bot's colour (`style`). */
  answer?: boolean;
  style?: CSSProperties;
  label?: string;
  title?: string;
  /** How many messages left: the arrow flies off at each one. */
  sends: number;
  onSend: () => void;
  onStop?: () => void;
  stopDisabled?: boolean;
}) {
  const arrow = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!sends || reducedMotion()) return;
    arrow.current?.animate?.(
      [
        { transform: "none", opacity: 1 },
        { transform: "translateY(-28px)", opacity: 0, offset: 0.45 },
        { transform: "translateY(26px)", opacity: 0, offset: 0.46 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 500, easing: "cubic-bezier(.4,0,.2,1)" },
    );
  }, [sends]);
  return (
    <IconButton
      onClick={stop ? onStop : onSend}
      disabled={stop ? stopDisabled : disabled}
      aria-busy={busy || undefined}
      style={style}
      data-answer={answer ? "" : undefined}
      data-stop={stop ? "" : undefined}
      data-ready={ready ? "" : undefined}
      className="kin-send"
      title={stop ? t("run.stop") : title}
      aria-label={stop ? t("run.stop") : label}
    >
      <span ref={arrow} className="kin-send-arrow" aria-hidden="true">
        <ArrowUpIcon size={19} />
      </span>
      <span className="kin-send-stop" aria-hidden="true" />
    </IconButton>
  );
}
