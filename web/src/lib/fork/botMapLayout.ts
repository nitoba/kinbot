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

/** How high an arc between two faces in one row rises over them: more for a longer reach, never more than 56 px. */
const lift = (a: Spot, b: Spot) => Math.min(56, Math.max(22, Math.abs(a.x - b.x) / 4));

/** One curve between two bots: a soft S from under the upper bot's caption to the lower face, or an arc over a row. */
export function linePath(a: Spot, b: Spot): string {
  if (sameRow(a, b)) {
    const [left, right] = a.x <= b.x ? [a, b] : [b, a];
    const y = (left.top + left.bottom) / 2;
    return `M ${round(left.x)} ${round(y)} Q ${round((left.x + right.x) / 2)} ${round(y - lift(a, b) * 2)} ${round(right.x)} ${round(y)}`;
  }
  const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
  const half = Math.max(0, lower.top - upper.foot) / 2;
  return `M ${round(upper.x)} ${round(upper.foot)} C ${round(upper.x)} ${round(upper.foot + half)} ${round(lower.x)} ${round(lower.top - half)} ${round(lower.x)} ${round(lower.top)}`;
}

/** The middle of that curve, where its count sits. */
export function linePoint(a: Spot, b: Spot): { x: number; y: number } {
  if (sameRow(a, b)) return { x: round((a.x + b.x) / 2), y: round((a.top + a.bottom) / 2 - lift(a, b)) };
  const [upper, lower] = a.top <= b.top ? [a, b] : [b, a];
  return { x: round((upper.x + lower.x) / 2), y: round((upper.foot + lower.top) / 2) };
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
