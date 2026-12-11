// Loading, one way for the whole app (docs/design/FINISH.md, "Loading"): shapes as big as what comes, that show only after
// 150 ms, stay at least 300 ms once shown, and cross-fade into the real thing. `Loading` is the gate; the `Bone*` pieces are the
// shapes (each is as tall as the piece it stands for, so nothing moves). Refreshing is not loading: keep what is on screen.
import { clsx } from "clsx";
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../../lib/i18n";
import { reducedMotion } from "../../../lib/kinbot/reducedMotion";
import { usePresence } from "../../../lib/kinbot/presence";
import { Skeleton } from "../Shimmer";

export const LOADING_DELAY = 150;
export const LOADING_MIN = 300;
const FADE = 180;

/** Nothing shown yet (the place is held), the shapes, the cross-fade, the real thing. */
export type LoadingPhase = "waiting" | "shown" | "leaving" | "ready";

/** Inside a `Loading` whose shapes were on screen a moment ago: a part of it that still loads goes on showing its own, with no gap. */
const AfterShapes = createContext(false);

/** `loading` means there is nothing to show yet; a refresh of something already on screen is not it. */
export function useLoading(loading: boolean, { delay = LOADING_DELAY, min = LOADING_MIN } = {}): LoadingPhase {
  const goingOn = useContext(AfterShapes);
  const [phase, setPhase] = useState<LoadingPhase>(loading ? (goingOn ? "shown" : "waiting") : "ready");
  const shownAt = useRef(0);
  // What came before the delay was up is drawn at once; what is gone again waits again.
  if (!loading && phase === "waiting") setPhase("ready");
  else if (loading && (phase === "ready" || phase === "leaving")) setPhase("waiting");
  useEffect(() => {
    if (loading) {
      if (phase !== "waiting") return;
      const timer = window.setTimeout(() => {
        shownAt.current = Date.now();
        setPhase("shown");
      }, delay);
      return () => window.clearTimeout(timer);
    }
    if (phase !== "shown" && phase !== "leaving") return;
    const wait = phase === "shown" ? Math.max(0, min - (Date.now() - shownAt.current)) : FADE;
    const next = phase === "shown" && !reducedMotion() ? "leaving" : "ready";
    const timer = window.setTimeout(() => setPhase(next), wait);
    return () => window.clearTimeout(timer);
  }, [loading, phase, delay, min]);
  return phase;
}

/** The shapes while there is nothing, then the content over them. `children` may be a function: it runs only once there is something. */
export function Loading({
  loading,
  skeleton,
  label = t("words.loadingLabel"),
  className,
  children,
}: {
  loading: boolean;
  skeleton: ReactNode;
  /** What a screen reader hears meanwhile. */
  label?: string;
  className?: string;
  children: ReactNode | (() => ReactNode);
}) {
  const phase = useLoading(loading);
  const holding = phase === "waiting" || phase === "shown";
  return (
    <div className={clsx("kf-loading", className)} aria-busy={holding || undefined}>
      {phase !== "ready" && (
        <div
          key="shapes"
          role={holding ? "status" : undefined}
          aria-label={holding ? label : undefined}
          aria-hidden={holding ? undefined : true}
          data-waiting={phase === "waiting" ? "" : undefined}
          data-shown={phase === "shown" ? "" : undefined}
          data-leaving={phase === "leaving" ? "" : undefined}
          className="shimmer-container"
        >
          {skeleton}
        </div>
      )}
      {!holding && (
        <div key="content" data-arriving={phase === "leaving" ? "" : undefined}>
          <AfterShapes value={phase === "leaving"}>
            {typeof children === "function" ? children() : children}
          </AfterShapes>
        </div>
      )}
    </div>
  );
}

/** A block that arrives or leaves late: the room opens and closes instead of shoving what is under it. */
export function Slot({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  const { mounted } = usePresence(open, 250);
  // Open from the start has nothing to open.
  const [wide, setWide] = useState(open);
  const [moving, setMoving] = useState(false);
  if (wide && !open) {
    setWide(false);
    setMoving(true);
  }
  useEffect(() => {
    if (!open || wide) return;
    // Two frames: the closed room has to be drawn before it can open.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        setMoving(true);
        setWide(true);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [open, wide]);
  useEffect(() => {
    if (!moving) return;
    const timer = window.setTimeout(() => setMoving(false), 260);
    return () => window.clearTimeout(timer);
  }, [moving]);
  if (!mounted) return null;
  return (
    <div
      className={clsx("kf-slot", className)}
      data-closed={wide ? undefined : ""}
      data-moving={moving ? "" : undefined}
      inert={!open}
    >
      <div>{children}</div>
    </div>
  );
}

const memory = (name: string) => `kinbot.shape.${name}`;

/**
 * How many there were last time (apps, rows, things that wait), so the shapes of this time are as many and nothing moves when
 * they arrive. `value` is undefined while it isn't known. This device only, and only a number: never what the things are.
 */
export function useRemembered(name: string, value: number | undefined, fallback: number): number {
  const [last] = useState(() => {
    try {
      const saved = Number.parseInt(localStorage.getItem(memory(name)) ?? "", 10);
      return Number.isFinite(saved) && saved >= 0 && saved <= 60 ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  useEffect(() => {
    if (value === undefined) return;
    try {
      localStorage.setItem(memory(name), String(value));
    } catch {
      /* A browser that keeps nothing guesses again next time. */
    }
  }, [name, value]);
  return value ?? last;
}

// ---- The shapes ----

/** A line, a block. */
export const Bone = Skeleton;

const list = (count: number) => Array.from({ length: Math.max(0, count) }, (_, index) => index);
/** Lines of different lengths, the same ones every time. */
const WIDTHS = [168, 124, 196, 142];
const DETAIL = [248, 190, 286, 214];

/** Lines of text. */
export function BoneText({ lines = 2, width = "100%" }: { lines?: number; width?: number | string }) {
  return (
    <div className="flex flex-col gap-2.5 py-1" style={{ width }}>
      {list(lines).map((line) => (
        <Bone key={line} width={line === lines - 1 ? "62%" : "100%"} height={10} radius={5} />
      ))}
    </div>
  );
}

/** A bot's face. */
export const BoneFace = ({ size = 36 }: { size?: number }) => <Bone width={size} height={size} radius={size} />;

/** One row: the tile, two lines, the control. As tall as `Row`. */
export function BoneRow({
  index = 0,
  lead = "tile",
  end = 150,
}: {
  index?: number;
  lead?: "tile" | "face" | "none";
  end?: number;
}) {
  return (
    <div className="kf-row" style={{ "--i": index } as CSSProperties}>
      <div className="kf-row-main">
        {lead === "tile" && <Bone width={38} height={38} radius={11} className="shrink-0" />}
        {lead === "face" && <BoneFace size={38} />}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Bone width={WIDTHS[index % 4]} height={11} radius={6} className="max-w-full" />
          <Bone width={DETAIL[index % 4]} height={9} radius={5} className="max-w-full" />
        </div>
      </div>
      {end > 0 && <Bone width={end} height={end > 60 ? 38 : 22} radius={11} className="max-sm:hidden" />}
    </div>
  );
}

/** A card of rows. */
export function BoneRows({ rows = 3, lead, end }: { rows?: number; lead?: "tile" | "face" | "none"; end?: number }) {
  return (
    <div className="kf-rows settings-card">
      {list(rows).map((index) => (
        <BoneRow key={index} index={index} lead={lead} end={end} />
      ))}
    </div>
  );
}

/** A card: a tile, two lines, and a meter or a line at its foot. */
export function BoneCard({ height = 130, meter = true }: { height?: number; meter?: boolean }) {
  return (
    <div className="kf-card flex flex-col justify-between p-4" style={{ minHeight: height }}>
      <div className="flex items-center gap-3.5">
        <Bone width={44} height={44} radius={13} className="shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Bone width="46%" height={12} radius={6} />
          <Bone width="64%" height={9} radius={5} />
        </div>
      </div>
      {meter ? <BoneMeter /> : <Bone width="34%" height={10} radius={5} />}
    </div>
  );
}

/** Cards in the grid they will be in; `className` is that grid's. */
export function BoneCards({
  count,
  height,
  meter,
  className,
}: {
  count: number;
  height?: number;
  meter?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      {list(count).map((index) => (
        <BoneCard key={index} height={height} meter={meter} />
      ))}
    </div>
  );
}

/** The words over a meter, and the meter. */
export function BoneMeter() {
  return (
    <div>
      <div className="flex h-[18px] items-center justify-between">
        <Bone width={74} height={10} radius={5} />
        <Bone width={108} height={10} radius={5} />
      </div>
      <Bone width="100%" height={6} radius={6} className="mt-2" />
    </div>
  );
}

/** A chart: bars on a line. */
export function BoneChart({ height = 160, bars = 14 }: { height?: number; bars?: number }) {
  return (
    <div className="flex items-end gap-2" style={{ height }}>
      {list(bars).map((bar) => (
        <Bone
          key={bar}
          width={`${100 / bars}%`}
          height={Math.round(height * (0.25 + 0.7 * Math.abs(Math.sin(bar * 1.7))))}
          radius={5}
        />
      ))}
    </div>
  );
}

/** A plain list (chats, results): a face or a dot and two lines, with no card. */
export function BoneList({ rows = 5, lead = true }: { rows?: number; lead?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      {list(rows).map((index) => (
        <div key={index} className="flex min-h-[52px] items-center gap-3 px-2">
          {lead && <BoneFace size={34} />}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Bone width={WIDTHS[index % 4]} height={10} radius={5} className="max-w-full" />
            <Bone width={DETAIL[index % 4]} height={9} radius={5} className="max-w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
