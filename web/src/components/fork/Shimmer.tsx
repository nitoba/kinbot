// fork: the loading pieces (tw-shimmer, Guide · Components › Loading · Shimmer in the design file).
import { clsx } from "clsx";
import type { CSSProperties, ReactNode } from "react";

/**
 * Stands in for Threebot's spinner wherever it was used: inside buttons, beside labels and in empty
 * panes. A rounded bar as tall as the old icon, a little wider, with the sweep running across it.
 */
export function Spinner({ size = 14 }: { size?: number }) {
  const style: CSSProperties = { width: Math.round(size * 1.8), height: Math.max(4, Math.round(size * 0.42)) };
  return (
    <span
      role="presentation"
      aria-hidden="true"
      className="kin-skeleton shimmer shimmer-bg inline-block shrink-0 rounded-full align-middle"
      style={style}
    />
  );
}

/** Live work in words: a muted label with the sweep, for "Reading nginx logs…" and "Running…". */
export function ShimmerText({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx("kin-shimmer-text shimmer", className)}>{children}</span>;
}

/** One placeholder in the final layout. Put several in a `shimmer-container` to share one sweep. */
export function Skeleton({
  width,
  height = 10,
  radius,
  className,
}: {
  width: number | string;
  height?: number;
  radius?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={clsx("kin-skeleton shimmer shimmer-bg", className)}
      style={{ width, height, borderRadius: radius }}
    />
  );
}
