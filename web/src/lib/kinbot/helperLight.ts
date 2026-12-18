// The light that runs along a helper card's line and border (docs/design/motion/helpers.html, the approved demo): a soft,
// thin glow, no dot. It leaves the trunk at the top of the tree, runs the branch to the card and goes once around the card's
// border. Here is only its geometry and its timing; the drawing is components/kinbot/HelperLight.tsx.

/** A rectangle in the page's coordinates (a DOMRect fits). */
export type Box = { left: number; top: number; right: number; bottom: number };

export type LightPaths = {
  /** From the top of the trunk, down it, along the branch and once around the card. */
  full: string;
  /** Once around the card, from where its branch meets it. */
  lap: string;
  /** Back along the branch and down the trunk to the footer. */
  out: string;
};

/** The corner radius of a helper card, and where its branch meets it (px from the card's top). */
export const CORNER = 16;
export const BRANCH_AT = 32;

const n = (value: number) => Math.round(value * 100) / 100;

/**
 * The paths of one card's light, in the card's own coordinates. `trunk` is the vertical line the cards hang from (its centre
 * is where the branch starts) and `tree` the area under it, whose bottom is where the line ends. The branch leaves the card
 * on the side that faces the trunk, whichever side that is (two columns, or one column with the trunk on the left).
 * A card with no trunk (the single helper's line) gets the lap alone. `corner` is the card's own border radius: the light runs
 * on the border's centre line, half a pixel in, so its corners are circular arcs of that radius less half a pixel, the same
 * curve the browser draws for the border (a quadratic curve there was pointier than the border and left it at the corners).
 */
export function lightPaths(card: Box, trunk: Box | null, tree: Box | null, corner = CORNER): LightPaths {
  const w = card.right - card.left;
  const h = card.bottom - card.top;
  const q = Math.max(0.5, Math.min(Number.isFinite(corner) ? corner : CORNER, w / 2, h / 2));
  const r = q - 0.5;
  const j = Math.min(BRANCH_AT, h - q);
  const trunkCentre = trunk ? trunk.left + (trunk.right - trunk.left) / 2 : card.left - 1;
  const trunkLeftOfCard = trunkCentre < card.left + w / 2;
  const x = trunkLeftOfCard ? 0.5 : w - 0.5;
  const far = w - x;
  const dx = trunkLeftOfCard ? 1 : -1;
  const tx = trunkCentre - card.left;
  const ty = (trunk?.top ?? card.top) - card.top;
  const s = dx === 1 ? 1 : 0; // clockwise when the light leaves by the left edge, the other way from the right
  const arc = (toX: number, toY: number) => `A${n(r)} ${n(r)} 0 0 ${s} ${n(toX)} ${n(toY)}`; // i18n-ok: SVG path data
  // i18n-ok: SVG path data
  const lap = `M${n(x)} ${j}V${n(q)}${arc(x + dx * r, 0.5)}H${n(far - dx * r)}${arc(far, q)}V${n(h - q)}${arc(far - dx * r, h - 0.5)}H${n(x + dx * r)}${arc(x, h - q)}V${j}`;
  if (!trunk || !tree) return { lap, full: lap, out: `M${n(x)} ${j}h0` }; // i18n-ok: SVG path data
  return {
    lap,
    full: `M${n(tx)} ${n(ty)}V${j}H${n(x)}${lap.slice(lap.indexOf("V"))}`, // i18n-ok: SVG path data
    out: `M${n(x)} ${j}H${n(tx)}V${n(tree.bottom - card.top - 6)}`, // i18n-ok: SVG path data
  };
}

export type LightMode = "loop" | "wait" | "finish" | "join" | "off";

/** One lap's timing per mode (ms), straight from the approved demo. `length` stretches the glow along the path. */
export const LIGHT_TIMING = {
  /** A helper at work: about 4.6 s a lap, forever. */
  loop: { ms: 4600, length: 1, once: false },
  /** A helper that needs the person: amber, gentler and a little shorter in the glow. */
  wait: { ms: 4200, length: 1.1, once: false },
  /** A helper that just finished: one lap, then it goes down the trunk. */
  finish: { ms: 1300, length: 1.6, once: true },
  /** The trunk, after the finishing lap. */
  finishOut: { ms: 1000, length: 1.2, once: true },
  /** Everyone is back: every card glows once. */
  join: { ms: 1500, length: 1.8, once: true },
} as const;

/** How long after the lap starts the trip down the trunk begins. */
export const FINISH_OUT_DELAY_MS = 1150;

/** The softly stacked strokes that make one glow: a long dash for each, shorter and shorter, all around the same centre. */
export const TAIL = Array.from({ length: 10 }, (_, k) => ({ dash: 44 - k * 4.4, width: 1.5, opacity: 0.09 }));
export const HALO = [
  { dash: 30, width: 5, opacity: 0.07 },
  { dash: 20, width: 8, opacity: 0.04 },
];

/** The keyframes of one stroke of dash length `dash` (a share of the path, 0 to 100). It rises, holds, then fades out. */
export function lightFrames(dash: number): Keyframe[] {
  const half = dash / 2;
  return [
    { strokeDashoffset: half + 22, opacity: 0 },
    { strokeDashoffset: half - 4, opacity: 1, offset: 0.18 },
    { strokeDashoffset: half - 96, opacity: 1, offset: 0.82 },
    { strokeDashoffset: half - 122, opacity: 0 },
  ];
}

/** The light stays under a handful of cards when there are many: only this many at a time. */
export const MAX_LIGHTS = 6;
