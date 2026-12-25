// The soft light along a helper card's line and border (lib/kinbot/helperLight.ts has the geometry and timing). Strokes
// stacked into a glow, animated with the Web Animations API on the dash offset: no dot, no filter, nothing in the DOM under
// reduced motion. It pauses while the card is off screen or the tab is hidden (`awake`), and a finished lap removes itself.
import { pageRect } from "../../lib/kinbot/pageUnits";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import { useStableCallback } from "../../lib/useStableCallback";
import {
  FINISH_OUT_DELAY_MS,
  HALO,
  LIGHT_TIMING,
  TAIL,
  lightFrames,
  lightPaths,
  type LightMode,
  type LightPaths,
} from "../../lib/kinbot/helperLight";

type Strokes = { d: string; timing: { ms: number; length: number; once: boolean }; delay: number }[];

/** What a mode draws: the strokes' paths, how long each runs and when it starts. */
function strokesOf(mode: Exclude<LightMode, "off">, paths: LightPaths, delay: number): Strokes {
  switch (mode) {
    case "loop":
      return [{ d: paths.full, timing: LIGHT_TIMING.loop, delay }];
    case "wait":
      return [{ d: paths.lap, timing: LIGHT_TIMING.wait, delay }];
    case "finish":
      return [
        { d: paths.lap, timing: LIGHT_TIMING.finish, delay: 0 },
        { d: paths.out, timing: LIGHT_TIMING.finishOut, delay: FINISH_OUT_DELAY_MS },
      ];
    case "join":
      return [{ d: paths.lap, timing: LIGHT_TIMING.join, delay }];
  }
}

export function HelperLight({
  mode,
  trunk,
  tree,
  awake,
  delay = 0,
  onDone,
}: {
  mode: LightMode;
  /** The trunk and the tree this card hangs from, read when the light is laid out. */
  trunk: () => Element | null;
  tree: () => Element | null;
  /** False while the card is off screen or the tab is hidden. */
  awake: boolean;
  /** A loop starts this long after it is drawn, so the cards of a team do not all glow in step. */
  delay?: number;
  /** A one-lap mode has finished. */
  onDone?: () => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const running = useRef<Animation[]>([]);
  const seen = useRef(awake); // the animations are made paused or running as the card is now
  const done = useStableCallback(() => onDone?.()); // a parent's re-render never restarts a lap
  const [paths, setPaths] = useState<LightPaths | null>(null);
  const off = mode === "off" || reducedMotion();

  // The geometry, from where the card, the trunk and the tree are now.
  useLayoutEffect(() => {
    const card = svg.current?.parentElement;
    if (off || !card) return;
    const measure = () => {
      const line = trunk();
      const area = tree();
      setPaths(
        lightPaths(
          pageRect(card.getBoundingClientRect()),
          line ? pageRect(line.getBoundingClientRect()) : null,
          area ? pageRect(area.getBoundingClientRect()) : null,
          parseFloat(getComputedStyle(card).borderTopLeftRadius), // the card's own corner, whatever the CSS says
        ),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    const area = tree();
    if (area) observer.observe(area);
    return () => observer.disconnect();
  }, [off, trunk, tree]);

  // The glow itself.
  useEffect(() => {
    const root = svg.current;
    if (off || !paths || !root) return;
    const groups = [...root.querySelectorAll<SVGGElement>("g[data-stroke]")];
    const strokes = strokesOf(mode, paths, delay);
    const animations: Animation[] = [];
    groups.forEach((group, at) => {
      const stroke = strokes[at];
      if (!stroke) return;
      for (const path of group.querySelectorAll<SVGPathElement>("path")) {
        if (typeof path.animate !== "function") continue; // an engine without the Web Animations API draws nothing
        const dash = Number(path.dataset.dash) * stroke.timing.length;
        const animation = path.animate(lightFrames(dash), {
          duration: stroke.timing.ms,
          iterations: stroke.timing.once ? 1 : Infinity,
          delay: stroke.delay,
          easing: stroke.timing.once ? "cubic-bezier(.4,0,.2,1)" : "cubic-bezier(.45,.1,.55,.9)",
          fill: "both",
        });
        // Cancelling rejects `finished`; a lap that is cut short is not an error anywhere.
        animation.finished?.catch(() => {});
        if (!seen.current) animation.pause();
        animations.push(animation);
      }
    });
    running.current = animations;
    const last = animations.at(-1);
    if (last && strokes.every((stroke) => stroke.timing.once))
      last.finished.then(
        () => done(),
        () => {},
      );
    return () => {
      for (const animation of animations) animation.cancel();
      running.current = [];
    };
  }, [off, paths, mode, delay, done]);

  // Off screen or hidden: it waits where it is.
  useEffect(() => {
    seen.current = awake;
    for (const animation of running.current) {
      if (awake) animation.play();
      else animation.pause();
    }
  }, [awake]);

  if (off) return null;
  const groups = mode === "finish" ? 2 : 1;
  return (
    <svg ref={svg} className="kin-hl" aria-hidden="true" focusable="false" data-mode={mode}>
      {paths &&
        strokesOf(mode as Exclude<LightMode, "off">, paths, delay)
          .slice(0, groups)
          .map((stroke, at) => (
            <g key={at} data-stroke={at}>
              {[...HALO, ...TAIL].map((line, index) => (
                <path
                  key={index}
                  d={stroke.d}
                  pathLength={100}
                  data-dash={line.dash}
                  strokeWidth={line.width}
                  strokeOpacity={line.opacity}
                  strokeDasharray={`${line.dash * stroke.timing.length} 300`}
                />
              ))}
            </g>
          ))}
    </svg>
  );
}
