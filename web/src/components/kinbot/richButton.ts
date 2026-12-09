// The look of a card's button (a rich card's footer: Try again, Stop, Dismiss, Open). The variants of the request cards:
// `primary` (the card's tint, at most one), `outline` and `soft`, and `go`, the green of a problem card's way out. The sizes follow the approval card's buttons: 36 px, 48 on a phone.
import { clsx } from "clsx";

export type RichVariant = "primary" | "go" | "outline" | "soft";

export const richButton = (variant: RichVariant, className?: string) =>
  clsx(
    "kin-state-btn inline-flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50 max-sm:h-12 max-sm:w-full max-sm:text-[15px]",
    `rich-${variant}`,
    variant !== "primary" && variant !== "go" && "font-medium",
    className,
  );
