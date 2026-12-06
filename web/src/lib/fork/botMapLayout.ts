// fork: where the org chart's lines go and which of them are worth drawing (delivery 7). Pure, so the geometry and the
// "readable with 3 bots and with 20" rules are testable without a browser. The component measures each face and hands the
// spots in; nothing here reads the DOM.
import type { TalkEdge } from "./botTalk.ts";

/**
 * A bot's place on the chart, in the chart's own pixels: its face's centre column and top and bottom edge, and `foot`,
 * the bottom of the whole bot with its caption ("Lead · role" under a lead), where a line down from it starts.
 */
export type Spot = { x: number; top: number; bottom: number; foot: number };

const round = (value: number) => Math.round(value * 10) / 10;
const sameRow = (a: Spot, b: Spot) => Math.abs(a.top - b.top) < Math.max(12, a.bottom - a.top);

/** Corner radius of an elbow: the lines turn with a soft corner, never an arc. */
const CORNER = 10;
/** How far under the upper bot's caption the line runs before it turns, and how far it keeps from a face it ends on. */
const BUS_MIN = 12;
const BUS_MAX = 28;
/** The count sits this far above the face a line ends on, on its last vertical. */
const CHIP_RISE = 12;
/** A line over a row climbs this far above the faces it jumps. */
const BRIDGE = 26;

type Point = [number, number];
type Route = { points: Point[]; chip: { x: number; y: number } };

/** Another bot in the same row, between the two, would sit on a straight line from one to the other. */
const blocked = (a: Spot, b: Spot, others: readonly Spot[]) => {
  const [low, high] = a.x <= b.x ? [a.x, b.x] : [b.x, a.x];
  return others.some((other) => other !== a && other !== b && sameRow(a, other) && other.x > low && other.x < high);
};

/**
 * The elbow between two bots, as the corners of a polyline: down from under the upper bot's caption to a bus, across to
 * the lower bot's column and down to its face; a row-mate is a straight line between the two faces, or, with a bot in
 * between, a bridge over the row. Which end is "upper" never matters: the route reads the same both ways.
 */
function route(a: Spot, b: Spot, others: readonly Spot[]): Route {
  const half = Math.max(a.bottom - a.top, b.bottom - b.top) / 2;
  // Two faces side by side, with room for a line between them (faces stacked on one column take the elbow below).
  if (sameRow(a, b) && Math.abs(a.x - b.x) > 2 * half + 8) {
    const [left, right] = a.x <= b.x ? [a, b] : [b, a];
    if (blocked(left, right, others)) {
      const top = Math.min(left.top, right.top);
      const y = top - BRIDGE;
      return {
        points: [
          [left.x, left.top],
          [left.x, y],
          [right.x, y],
          [right.x, right.top],
        ],
        chip: { x: (left.x + right.x) / 2, y },
      };
    }
    const y = (left.top + left.bottom) / 2;
    return {
      points: [
        [left.x + half, y],
        [right.x - half, y],
      ],
      chip: { x: (left.x + right.x) / 2, y },
    };
  }
  const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
  const room = Math.max(0, lower.top - upper.foot);
  const bus = upper.foot + Math.min(BUS_MAX, Math.max(BUS_MIN, room * 0.3));
  return {
    points: [
      [upper.x, upper.foot],
      [upper.x, bus],
      [lower.x, bus],
      [lower.x, lower.top],
    ],
    chip: { x: lower.x, y: lower.top - CHIP_RISE },
  };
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
  return rounded(route(a, b, others).points);
}

/** Where that connector's count sits: just above the lower face, or mid-way along a peer line. */
export function linePoint(a: Spot, b: Spot, others: readonly Spot[] = []): { x: number; y: number } {
  const { chip } = route(a, b, others);
  return { x: round(chip.x), y: round(chip.y) };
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
