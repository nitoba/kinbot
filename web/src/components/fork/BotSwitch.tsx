// fork: an on/off switch in the bot's colour ("Toggle" in the Routines frames). It reads --bot from the nearest bot
// surface (`botTokens`), so a routine's switch is its bot's.
import { clsx } from "clsx";

export function BotSwitch({
  checked,
  onChange,
  label,
  disabled,
  busy,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        "relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 max-md:before:absolute max-md:before:-inset-3 max-md:before:content-['']",
        checked ? "bg-bot" : "bg-fill-2",
        busy && "animate-pulse",
      )}
    >
      <span
        className={clsx(
          // Anchored to the track's left edge, 2 px in; on, it slides the 16 px the 36 px track leaves.
          "absolute top-0.5 left-0.5 size-4 rounded-full transition-transform",
          checked ? "translate-x-4 bg-on-bot" : "translate-x-0 bg-text-subtle",
        )}
      />
    </button>
  );
}
