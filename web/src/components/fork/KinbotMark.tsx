// fork: Kinbot's logo, "Porcelana" (docs/design/DESIGN.md, Marca › Logo; reference art in docs/design/logo/). A neutral
// character with the bots' 3D material and a glass bulb on its antenna that shows the gateway's state: green, green with
// a breathing halo while a bot works, amber and flickering while the link retries, red with closed eyes when it is down.
// Ported from mark-{dark,light}-{state}.svg; colours come from fork-logo.css, so the body follows the theme (light on
// dark themes, dark on light ones) in all palettes. Under 24 px the volume goes: no shine, no cheeks, no filters.
import { useEffect, useId, useRef } from "react";
import { clsx } from "clsx";
import type { MarkState } from "../../lib/fork/markState";
import { followPointer, type KinbotMood } from "../../lib/fork/kinbotMood";

/** Under this size the mark is flat, as the guide's size row says. */
export const MARK_FLAT_BELOW = 24;

const LAMPS = [
  { tone: "ok", hi: "#8af7c6", lo: "#00c972", on: ["ok", "working"] },
  { tone: "amber", hi: "#ffe08a", lo: "#ffb224", on: ["reconnecting"] },
  { tone: "red", hi: "#ff9ea2", lo: "#e5484d", on: ["down"] },
] as const;

/** The eyes' origins; the open eye and the closed one are drawn relative to it. */
const EYES = [40.448, 73.4208] as const;

export function KinbotMark({
  size,
  state = "ok",
  mood,
  follow = false,
  className,
  title,
}: {
  size: number;
  state?: MarkState;
  /**
   * How the face feels (the onboarding's host). Left out, the mark is drawn exactly as the sidebar and the favicon have it.
   * The lamp is still `state`'s: `lampFor` (lib/fork/kinbotMood.ts) says what a mood asks of it.
   */
  mood?: KinbotMood;
  /** The eyes follow the pointer by a few pixels (off under reduced motion). Only a mark with a `mood` follows. */
  follow?: boolean;
  className?: string;
  /** The accessible name when the mark stands alone; without it the mark is decoration. */
  title?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const flat = size < MARK_FLAT_BELOW;
  const id = (name: string) => `${uid}-${name}`;
  const face = useRef<SVGSVGElement>(null);
  const gazing = follow && mood !== undefined;
  useEffect(() => (gazing && face.current ? followPointer(face.current) : undefined), [gazing]);
  return (
    <svg
      ref={face}
      className={clsx("kin-logo", className)}
      width={size}
      height={size}
      viewBox="0 0 128 128"
      data-state={state}
      data-mood={mood}
      data-flat={flat ? "" : undefined}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        {LAMPS.map((lamp) => (
          <radialGradient
            key={lamp.tone}
            id={id(`lamp-${lamp.tone}`)}
            cx="0"
            cy="0"
            r="1"
            gradientUnits="userSpaceOnUse"
            gradientTransform="matrix(0 -15.232 15.232 0.000001 7.616 6.528)"
          >
            <stop offset="0" stopColor={lamp.hi} />
            <stop offset="0.7" stopColor={lamp.lo} />
          </radialGradient>
        ))}
        <radialGradient
          id={id("body")}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="matrix(0 -80.896 94.208 0.000001 37.6832 22.2464)"
        >
          <stop className="kin-logo-body-0" offset="0" />
          <stop className="kin-logo-body-1" offset="0.55" />
          <stop className="kin-logo-body-2" offset="1" />
        </radialGradient>
        {!flat && (
          <>
            <g id={id("shape")}>
              <rect width="117.76" height="101.12" rx="38.4" />
            </g>
            <filter
              id={id("shade")}
              filterUnits="userSpaceOnUse"
              x="-26.88"
              y="-35.84"
              width="171.52"
              height="172.8"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur in="SourceAlpha" stdDeviation="8.96" result="moved" />
              <feOffset in="moved" dx="0" dy="-8.96" result="moved" />
              <feFlood floodColor="#000000" floodOpacity="0.251" />
              <feComposite in2="SourceAlpha" operator="in" />
              <feComposite in2="moved" operator="out" />
            </filter>
            <filter
              id={id("light")}
              filterUnits="userSpaceOnUse"
              x="-9.6"
              y="-14.72"
              width="136.96"
              height="130.56"
              colorInterpolationFilters="sRGB"
            >
              <feGaussianBlur in="SourceAlpha" stdDeviation="3.2" result="moved" />
              <feOffset in="moved" dx="0" dy="5.12" result="moved" />
              <feFlood floodColor="#ffffff" floodOpacity="0.502" />
              <feComposite in2="SourceAlpha" operator="in" />
              <feComposite in2="moved" operator="out" />
            </filter>
          </>
        )}
      </defs>
      <rect className="kin-logo-antenna" x="60.48" y="12.8" width="7.04" height="16.64" />
      <circle className="kin-logo-halo" cx="64" cy="10.88" r="23.936" fill="#00c972" fillOpacity="0.251" />
      <g className="kin-logo-bulb">
        {LAMPS.map((lamp) => (
          <circle
            key={lamp.tone}
            className="kin-logo-lamp"
            data-lamp={lamp.tone}
            cx="64"
            cy="10.88"
            r="10.88"
            fill={`url(#${id(`lamp-${lamp.tone}`)})`}
            style={{ opacity: (lamp.on as readonly string[]).includes(state) ? 1 : 0 }}
          />
        ))}
        {!flat && (
          <circle className="kin-logo-glint" cx="61.1712" cy="7.1808" r="3.264" fill="#ffffff" fillOpacity="0.8" />
        )}
      </g>
      <rect x="5.12" y="26.88" width="117.76" height="101.12" rx="38.4" fill={`url(#${id("body")})`} />
      {!flat && (
        <>
          <use transform="translate(5.12 26.88)" href={`#${id("shape")}`} filter={`url(#${id("shade")})`} />
          <use transform="translate(5.12 26.88)" href={`#${id("shape")}`} filter={`url(#${id("light")})`} />
        </>
      )}
      {EYES.map((x, side) => (
        <g key={x} transform={`translate(${x} 63.2832)`} data-eye={mood ? side : undefined}>
          {mood ? (
            <g className="kin-logo-gaze">
              <Eye flat={flat} />
              <MoodEye side={side} />
            </g>
          ) : (
            <Eye flat={flat} />
          )}
          <rect className="kin-logo-lid" x="-2.3552" y="10.5984" width="18.842" height="5.888" rx="2.944" />
        </g>
      ))}
      {mood && <MoodMouth />}
      {!flat && (
        <>
          <ellipse className="kin-logo-cheek" cx="33.3826" cy="94.2844" rx="9.421" ry="4.71" fill="#ff8fa3" />
          <ellipse className="kin-logo-cheek" cx="94.6178" cy="94.2844" rx="9.421" ry="4.71" fill="#ff8fa3" />
        </>
      )}
    </svg>
  );
}

/** The open eye: its pupil and, above the flat size, the reflex. */
function Eye({ flat }: { flat: boolean }) {
  return (
    <g className="kin-logo-eye">
      <rect className="kin-logo-pupil" width="14.131" height="23.552" rx="7.066" />
      {!flat && (
        <circle className="kin-logo-eye-glint" cx="8.903" cy="5.794" r="2.968" fill="#ffffff" fillOpacity="0.902" />
      )}
    </g>
  );
}

/** What a mood draws over an eye: the happy arc, the brow, the round eye. Fork-logo.css shows the one the mood asks for. */
function MoodEye({ side }: { side: number }) {
  return (
    <>
      <path className="kin-logo-mood kin-logo-arc" d="M0.5 15 Q7 2.5 13.6 15" />
      <path className="kin-logo-mood kin-logo-brow" d={side === 0 ? "M-1 1 L13 -4" : "M1 -4 L15 1"} />
      <circle className="kin-logo-round" cx="7.066" cy="13.8" r="9" />
    </>
  );
}

/** The celebrating mouth and the small "o" of a surprise. */
function MoodMouth() {
  return (
    <>
      <path className="kin-logo-grin" d="M54 89 Q64 89 74 89 Q72 101 64 101 Q56 101 54 89 Z" />
      <ellipse className="kin-logo-o" cx="64" cy="95" rx="4.2" ry="5" />
    </>
  );
}
