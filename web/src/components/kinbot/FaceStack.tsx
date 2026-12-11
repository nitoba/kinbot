// Small faces side by side, each one cut out of the one before it. The cut follows the face's own outline (hexagon,
// drop, picture…): an SVG filter grows whatever was drawn by `ring` px and fills it with what is behind the row. The
// filter sits inside the row, so it reads the row's own --face-ring-base and --face-ring-tint (foundations.css, "Faces:
// the status badge") and the cut turns with it on hover and when selected.
import { useId, type ReactNode } from "react";
import { clsx } from "clsx";

export function FaceStack({
  faces,
  overlap,
  ring = 2,
  surface = "chat",
  className,
  children,
}: {
  faces: readonly { key: string; face: ReactNode }[];
  /** How far a face sits over the one before it, in px. */
  overlap: number;
  /** How wide the cut is, in px. */
  ring?: number;
  /** What the page behind the row is; the row's own wash comes on top of it. */
  surface?: "chat" | "sidebar";
  className?: string;
  /** What follows the faces ("+3"). */
  children?: ReactNode;
}) {
  const id = `kin-cut-${useId().replace(/[^\w-]/g, "")}`;
  return (
    <span className={clsx("kin-face-stack", className)} data-surface={surface} aria-hidden="true">
      {faces.length > 1 && (
        <svg width="0" height="0" className="kin-face-cut">
          <filter id={id} x="-50%" y="-50%" width="200%" height="200%" colorInterpolationFilters="sRGB">
            {/* A blur as wide as the cut, hardened: the outline grown by `ring`, still round where the face is round. */}
            <feGaussianBlur in="SourceAlpha" stdDeviation={ring} />
            <feComponentTransfer result="grown">
              <feFuncA type="linear" slope={ring * 5} intercept={0.5 - ring * 5 * 0.16} />
            </feComponentTransfer>
            <feFlood className="kin-face-cut-base" />
            <feComposite in2="grown" operator="in" result="base" />
            <feFlood className="kin-face-cut-tint" />
            <feComposite in2="grown" operator="in" result="tint" />
            <feMerge>
              <feMergeNode in="base" />
              <feMergeNode in="tint" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </svg>
      )}
      {faces.map(({ key, face }, index) => (
        <span
          key={key}
          className="kin-member-face"
          style={index ? { marginLeft: -overlap, filter: `url(#${id})` } : undefined}
        >
          {face}
        </span>
      ))}
      {children}
    </span>
  );
}
