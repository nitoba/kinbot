// fork: where the org chart's lines go and which of them are worth drawing (delivery 7). Pure, so the geometry and the
// "readable with 3 bots and with 20" rules are testable without a browser. The component measures each face and hands the
// spots in; nothing here reads the DOM.
import type { TalkEdge } from "./botTalk.ts";

type Rect = { left: number; right: number; top: number; bottom: number };

/**
 * A bot's place on the chart, in the chart's own pixels: its face's centre column and top and bottom edge, and `foot`,
 * the bottom of the whole bot with its caption ("Lead · role" under a lead), where a line down from it starts. A bot in
 * a section also has the section's top border (`box`) and, when the section's name sits on that border, the name's box
 * (`label`): a line comes into the section through the border, never through its name.
 */
export type Spot = { x: number; top: number; bottom: number; foot: number; box?: number; label?: Rect };

const round = (value: number) => Math.round(value * 10) / 10;
const sameRow = (a: Spot, b: Spot) => Math.abs(a.top - b.top) < Math.max(12, a.bottom - a.top);

/** Corner radius of an elbow: the lines turn with a soft corner, never an arc. */
const CORNER = 10;
/** How far under the upper bot's caption the line runs before it turns, and how far it keeps from a face it ends on. */
const BUS_MIN = 12;
const BUS_MAX = 28;
/** A line over a row of bots outside a section climbs this far above the faces it jumps. */
const BRIDGE = 26;
/** How far a line keeps from the side of a section's name it goes around. */
const LABEL_GAP = 8;
/** A count's box ("⇆ 12", mono 11 px, 20 px line, border), and the room kept around it. */
const CHIP_W = 52;
const CHIP_H = 22;
/** Candidate spots for a count are tried this far apart along its own line. */
const STEP = 6;

type Point = [number, number];

/** Where a line coming down into `spot` must already be above: its section's name, or its border, or its face. */
const gateOf = (spot: Spot) => Math.min(spot.label?.top ?? Infinity, spot.box ?? Infinity, spot.top);
/** The lane inside a section between its name (or border) and the faces, where a line runs sideways. */
const laneOf = (spot: Spot) => {
  const ceiling = Math.max(spot.label?.bottom ?? -Infinity, spot.box ?? -Infinity);
  return Number.isFinite(ceiling) && ceiling < spot.top ? (ceiling + spot.top) / 2 : null;
};
/** The section's name stands over this column. */
const underLabel = (spot: Spot, x: number) =>
  !!spot.label && x >= spot.label.left - LABEL_GAP && x <= spot.label.right + LABEL_GAP;

/** Another bot in the same row, between the two, would sit on a straight line from one to the other. */
const blocked = (a: Spot, b: Spot, others: readonly Spot[]) => {
  const [low, high] = a.x <= b.x ? [a.x, b.x] : [b.x, a.x];
  return others.some((other) => other !== a && other !== b && sameRow(a, other) && other.x > low && other.x < high);
};

/**
 * The elbow between two bots, as the corners of a polyline: down from under the upper bot's caption to a bus in the gap
 * above the lower bot's section, across to the lower bot's column and down to its face; when the section's name stands
 * on that column, the line comes in beside the name and runs over to the face in the lane under it. A row-mate is a
 * straight line between the two faces, or, with a bot in between, a bridge over the row (inside a section, in the lane
 * under its name). Which end is "upper" never matters: the route reads the same both ways.
 */
function route(a: Spot, b: Spot, others: readonly Spot[]): Point[] {
  const half = Math.max(a.bottom - a.top, b.bottom - b.top) / 2;
  // Two faces side by side, with room for a line between them (faces stacked on one column take the elbow below).
  if (sameRow(a, b) && Math.abs(a.x - b.x) > 2 * half + 8) {
    const [left, right] = a.x <= b.x ? [a, b] : [b, a];
    if (blocked(left, right, others)) {
      const lanes = [laneOf(left), laneOf(right)].filter((lane): lane is number => lane !== null);
      const y = lanes.length ? Math.min(...lanes) : Math.min(left.top, right.top) - BRIDGE;
      return [
        [left.x, left.top],
        [left.x, y],
        [right.x, y],
        [right.x, right.top],
      ];
    }
    const y = (left.top + left.bottom) / 2;
    return [
      [left.x + half, y],
      [right.x - half, y],
    ];
  }
  const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
  const room = Math.max(0, gateOf(lower) - upper.foot);
  const bus = upper.foot + Math.min(BUS_MAX, Math.max(BUS_MIN, room * 0.3), room / 2);
  const lane = laneOf(lower);
  if (lane !== null && underLabel(lower, lower.x)) {
    const side = lower.label!.right + LABEL_GAP;
    return [
      [upper.x, upper.foot],
      [upper.x, bus],
      [side, bus],
      [side, lane],
      [lower.x, lane],
      [lower.x, lower.top],
    ];
  }
  return [
    [upper.x, upper.foot],
    [upper.x, bus],
    [lower.x, bus],
    [lower.x, lower.top],
  ];
}

/** A polyline with its corners rounded; points on one line, or the same point twice, add no corner. */
function rounded(corners: Point[]): string {
  const points = corners.filter(
    (point, index) => index === 0 || point[0] !== corners[index - 1]![0] || point[1] !== corners[index - 1]![1],
  );
  let d = `M ${round(points[0]![0])} ${round(points[0]![1])}`;
  for (let index = 1; index < points.length; index++) {
    const [x, y] = points[index]!;
    const before = points[index - 1]!;
    const after = points[index + 1];
    if (!after) {
      d += ` L ${round(x)} ${round(y)}`;
      continue;
    }
    const inLength = Math.hypot(x - before[0], y - before[1]);
    const outLength = Math.hypot(after[0] - x, after[1] - y);
    const straight = (x - before[0]) * (after[1] - y) === (y - before[1]) * (after[0] - x);
    const radius = Math.min(CORNER, inLength / 2, outLength / 2);
    if (straight) continue; // the next segment carries on along the same line
    if (radius < 0.5) {
      d += ` L ${round(x)} ${round(y)}`;
      continue;
    }
    const start = [x - ((x - before[0]) / inLength) * radius, y - ((y - before[1]) / inLength) * radius];
    const end = [x + ((after[0] - x) / outLength) * radius, y + ((after[1] - y) / outLength) * radius];
    d += ` L ${round(start[0]!)} ${round(start[1]!)} Q ${round(x)} ${round(y)} ${round(end[0]!)} ${round(end[1]!)}`;
  }
  return d;
}

/**
 * One connector between two bots (orthogonal, soft corners). `others` are the other faces on the chart: a row-mate pair
 * with one of them between draws a bridge over the row instead of a line through it.
 */
export function linePath(a: Spot, b: Spot, others: readonly Spot[] = []): string {
  return rounded(route(a, b, others));
}

const chipBox = ([x, y]: Point): Rect => ({
  left: x - CHIP_W / 2,
  right: x + CHIP_W / 2,
  top: y - CHIP_H / 2,
  bottom: y + CHIP_H / 2,
});
const overlaps = (a: Rect, b: Rect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const faceBox = (spot: Spot): Rect => {
  const half = (spot.bottom - spot.top) / 2;
  return { left: spot.x - half, right: spot.x + half, top: spot.top, bottom: spot.bottom };
};
/** The point lies on one of the polyline's runs. */
const onRoute = ([x, y]: Point, points: Point[]) =>
  points.slice(1).some(([x2, y2], index) => {
    const [x1, y1] = points[index]!;
    return (
      Math.abs((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) / Math.max(1, Math.hypot(x2 - x1, y2 - y1)) < 2 &&
      x >= Math.min(x1, x2) - 1 &&
      x <= Math.max(x1, x2) + 1 &&
      y >= Math.min(y1, y2) - 1 &&
      y <= Math.max(y1, y2) + 1
    );
  });

/**
 * Where a count may sit on its own line, best first: the middle of its sideways run, then out from there along it, then
 * the rest of the line in the open, never on the very corner or across the faces at its ends.
 */
function candidates(points: Point[]): Point[] {
  const runs = points.slice(1).map((end, index) => [points[index]!, end] as const);
  const horizontal = runs
    .filter(([from, to]) => from[1] === to[1])
    .toSorted((a, b) => Math.abs(b[1][0] - b[0][0]) - Math.abs(a[1][0] - a[0][0]));
  const vertical = runs.filter(([from, to]) => from[0] === to[0]).toReversed();
  const along = ([from, to]: readonly [Point, Point], margin: number): Point[] => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (length < 2 * margin) return [[(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]];
    const mid = length / 2;
    const out: Point[] = [];
    for (let offset = 0; offset <= mid - margin; offset += STEP) {
      for (const at of offset ? [mid - offset, mid + offset] : [mid]) {
        const t = at / length;
        out.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
      }
    }
    return out;
  };
  return [...horizontal.flatMap((run) => along(run, CHIP_W / 2)), ...vertical.flatMap((run) => along(run, CHIP_H / 2))];
}

/**
 * Where each line's count sits: on a stretch of its own line that no other line runs along, clear of every other
 * count, every face and every section name; failing that, clear of the other counts on any stretch of its line;
 * failing that, the middle of its sideways run. Placed in the order given.
 */
export function chipPoints(
  lines: readonly { id: string; from: Spot; to: Spot }[],
  others: readonly Spot[] = [],
): Map<string, { x: number; y: number }> {
  const routes = new Map(lines.map((line) => [line.id, route(line.from, line.to, others)]));
  const faces = others.map(faceBox);
  const labels = others.flatMap((spot) => (spot.label ? [spot.label] : []));
  // A count never sits on a section's top border: it belongs in the gap above it or inside the box.
  const borders = [...new Set(others.flatMap((spot) => (spot.box === undefined ? [] : [spot.box])))].map((y) => ({
    left: -Infinity,
    right: Infinity,
    top: y - 1,
    bottom: y + 1,
  }));
  const blockers = [...faces, ...labels, ...borders];
  const taken: Rect[] = [];
  const placed = new Map<string, { x: number; y: number }>();
  for (const line of lines) {
    const own = routes.get(line.id)!;
    const options = candidates(own);
    const clear = (point: Point) => {
      const box = chipBox(point);
      return !taken.some((other) => overlaps(box, other)) && !blockers.some((other) => overlaps(box, other));
    };
    const alone = (point: Point) => ![...routes].some(([id, points]) => id !== line.id && onRoute(point, points));
    const point =
      options.find((option) => clear(option) && alone(option)) ??
      options.find((option) => clear(option)) ??
      options.find((option) => !taken.some((other) => overlaps(chipBox(option), other))) ??
      options[0]!;
    taken.push(chipBox(point));
    placed.set(line.id, { x: round(point[0]), y: round(point[1]) });
  }
  return placed;
}

export type LineKind = "a-lot" | "talked" | "reports";
export type MapLine = {
  /** Stable for a pair, whichever way it is read. */
  id: string;
  from: string;
  to: string;
  kind: LineKind;
  count: number;
  /** A line from the head: it takes the head's colour. Every other line is neutral. */
  lead: boolean;
  /** Draws its count. */
  chip: boolean;
  /** Fades while another bot is the one being looked at. */
  dim: boolean;
};

export const lineId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Past this many lines with a count, only the ones touching the bot in focus keep theirs. */
export const CHIP_LIMIT = 10;
/** Talk lines between bots other than the head: the busiest few stay drawn, the rest wait for their bot to be looked at. */
export const PEER_LIMIT = 12;

/**
 * The lines to draw. Every "reports to" line is there (light, dashed) unless the pair talked, in which case the talk
 * line replaces it. Talk lines that touch the head always stay; between two other bots only the busiest PEER_LIMIT do,
 * plus any that touch `active` (the bot hovered or selected), so a chart with 20 bots shows its main lines and the
 * rest on demand. Counts show on every talk line while there are few of them, and on `active`'s lines otherwise.
 */
export function mapLines({
  reports,
  edges,
  head,
  active,
}: {
  reports: readonly { from: string; to: string }[];
  edges: readonly TalkEdge[];
  head: string | null;
  active: string | null;
}): MapLine[] {
  const touches = (a: string, b: string) => active !== null && (a === active || b === active);
  const isLead = (a: string, b: string) => head !== null && (a === head || b === head);
  let peers = 0;
  const talk: MapLine[] = [];
  for (const edge of edges) {
    const lead = isLead(edge.from, edge.to);
    if (!lead && !touches(edge.from, edge.to) && peers >= PEER_LIMIT) continue;
    if (!lead) peers += 1;
    talk.push({
      id: lineId(edge.from, edge.to),
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      count: edge.count,
      lead,
      chip: edges.length <= CHIP_LIMIT || touches(edge.from, edge.to),
      dim: active !== null && !touches(edge.from, edge.to),
    });
  }
  const talked = new Set(talk.map((line) => line.id));
  const structure: MapLine[] = reports
    .filter((report) => !talked.has(lineId(report.from, report.to)))
    .map((report) => ({
      id: lineId(report.from, report.to),
      from: report.from,
      to: report.to,
      kind: "reports",
      count: 0,
      lead: true,
      chip: false,
      dim: active !== null && !touches(report.from, report.to),
    }));
  // Light lines first so the busy ones sit on top of them.
  return [...structure, ...talk.toSorted((a, b) => a.count - b.count)];
}
