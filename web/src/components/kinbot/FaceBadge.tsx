// The status badge on a bot's face (Guide · Characters). It draws whatever kind it is given; which kind a face
// wears comes from lib/kinbot/faceBadge.ts, from the same state that picks the character's pose.
import { HandIcon, HourglassIcon, MonitorOffIcon, MoonIcon, PauseIcon, XIcon } from "../../icons";
import { useEffect, useState } from "react";
import { BADGE_GLYPH_MIN, badgeDiameter, FACE_BADGE_LABEL, type FaceBadgeKind } from "../../lib/kinbot/faceBadge";
import { reducedMotion } from "../../lib/kinbot/faceMotion";

/** What the page behind the face is, so the ring that separates the chip from the face matches it. */
export type FaceSurface = "chat" | "sidebar" | "elevated";

/** The leave animation is --motion-out (120 ms); the node stays this long, then goes. */
const LEAVE_MS = 130;

function Glyph({ kind, size }: { kind: FaceBadgeKind; size: number }) {
  if (kind === "working") {
    return (
      <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true" className="kin-working-dots">
        <circle cx="2" cy="5" r="0.95" />
        <circle cx="5" cy="5" r="0.95" />
        <circle cx="8" cy="5" r="0.95" />
      </svg>
    );
  }
  const Icon =
    kind === "waiting"
      ? HandIcon
      : kind === "sleeping"
        ? MoonIcon
        : kind === "paused"
          ? PauseIcon
          : kind === "stuck"
            ? HourglassIcon
            : kind === "offline"
              ? MonitorOffIcon
              : XIcon;
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * The badge at a face's bottom-right. `kind` null means no badge: a chip that was showing leaves with a quick
 * shrink, and one that arrives, or changes kind, pops in. Not on the first render, so a list does not pop at once, and
 * not on the first reading after `ready` (T3's shell snapshot), which is the page's real first render.
 * `silent`: the text beside the face already says the status, so the chip is not read out again.
 */
export function FaceBadge({
  kind,
  size,
  surface = "chat",
  ready = true,
  silent = false,
  label,
}: {
  kind: FaceBadgeKind | null;
  size: number;
  surface?: FaceSurface;
  ready?: boolean;
  silent?: boolean;
  /** Says why a "paused" chip is paused, or until when a bot sleeps; any other kind keeps its own label. */
  label?: string;
}) {
  const diameter = badgeDiameter(size);
  // What the chip shows is kept apart from `kind`, so it can outlive a null while it leaves. It follows `kind` during
  // render (React's way to derive state from props); only the end of the leave is a timer.
  const [handled, setHandled] = useState({ kind, ready });
  const [view, setView] = useState({ kind, leaving: false, pop: false });
  if (handled.kind !== kind || handled.ready !== ready) {
    setHandled({ kind, ready });
    const animate = handled.ready && !reducedMotion();
    if (handled.kind !== kind) {
      if (kind) setView({ kind, leaving: false, pop: animate });
      else if (view.kind) setView({ kind: animate ? view.kind : null, leaving: animate, pop: false });
    }
  }
  const leaving = view.leaving;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setView({ kind: null, leaving: false, pop: false }), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  if (!view.kind || !diameter) return null;
  const glyph = diameter >= BADGE_GLYPH_MIN;
  return (
    <span
      key={view.kind}
      {...(silent
        ? { "aria-hidden": true }
        : {
            role: "img",
            "aria-label":
              ((view.kind === "paused" || view.kind === "sleeping") && label) || FACE_BADGE_LABEL[view.kind],
          })}
      className="kin-face-badge"
      data-kind={view.kind}
      data-surface={surface}
      data-pop={view.pop ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      style={{ width: diameter, height: diameter, ["--face-badge-ring-w" as string]: diameter >= 14 ? "2px" : "1px" }}
    >
      {glyph && <Glyph kind={view.kind} size={Math.round(diameter * 0.62)} />}
    </span>
  );
}
