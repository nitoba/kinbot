// The rounded square behind an icon, a logo or a letter, always a step lighter than the card it is on. With no `tint` the
// icon is the text's own colour; a state (`success`, `warn`, `danger`, `bot`) or any CSS colour tints the square and the icon.
import { clsx } from "clsx";
import type { CSSProperties, ReactNode } from "react";

const STATES = ["success", "warn", "danger", "bot"] as const;
export type TileTint = (typeof STATES)[number];

export function Tile({
  size = 38,
  tint,
  bare,
  className,
  style,
  children,
}: {
  /** 38 in a row, 44 in a card. */
  size?: number;
  tint?: TileTint | (string & {});
  /** No square: the child is already a picture (a face). */
  bare?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const state = STATES.find((name) => name === tint);
  return (
    <span
      aria-hidden="true"
      data-tint={tint ? (state ?? "own") : undefined}
      data-bare={bare ? "" : undefined}
      style={
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.29),
          ...(tint && !state ? { "--tint": tint } : null),
          ...style,
        } as CSSProperties
      }
      className={clsx("kf-tile", className)}
    >
      {children}
    </span>
  );
}
