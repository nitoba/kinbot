// The Bot map of a crew with no sections yet: the main bot in the middle, the others around it, and the lines of who talked
// with whom. The chart (BotMapChart.tsx) takes over once there are sections, or while they are edited. It is the chart's own
// nodes, lines and counts, placed by angle instead of by row.
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { clsx } from "clsx";
import type { BotMapModel } from "../../lib/kinbot/botMap";
import { botMapOrbit } from "../../lib/kinbot/botMapOrbit";
import type { MapLine } from "../../lib/kinbot/botMapLayout";
import { botTokens } from "../../lib/kinbot/botTokens";
import { edgesOf, type TalkEdge } from "../../lib/kinbot/botTalk";
import { MapLegend } from "./BotMapChart";
import { BotNode, tipOf, type NodeHandlers } from "./BotMapNode";

/** Past this many around the middle, rows read better than a ring. */
export const ORBIT_LIMIT = 8;
/** Where a line leaves a face: its radius and a little air. */
const REACH = { lead: 78, bot: 58 };

export function BotMapOrbit({
  model,
  lines,
  edges,
  active,
  selected,
  nameOf,
  headColor,
  onPick,
  onHover,
}: {
  model: BotMapModel;
  lines: MapLine[];
  edges: TalkEdge[];
  active: string | null;
  selected: string | null;
  nameOf: (slug: string) => string;
  headColor: string | undefined;
  onPick: (slug: string) => void;
  onHover: (slug: string | null) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 820, h: 620 });
  const [hovered, setHovered] = useState<string | null>(null);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: w, clientHeight: h } = element;
      if (w && h) setSize((now) => (now.w === w && now.h === h ? now : { w, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const everyone = [...model.leads, ...model.unsectioned];
  const { center, rings, places } = botMapOrbit(everyone.length, size);
  const at = new Map(everyone.map((bot, index) => [bot.slug, places[index]!]));
  const handlers: NodeHandlers = {
    onPick,
    onHover: (slug) => {
      setHovered(slug);
      onHover(slug);
    },
    onDragStart: () => {},
    onDragEnd: () => {},
  };
  return (
    <div ref={stage} data-layout="orbit" className="map-orbit">
      {rings.map(({ rx, ry }, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="map-ring"
          style={
            { left: center.x - rx, top: center.y - ry, width: rx * 2, height: ry * 2, "--i": index } as CSSProperties
          }
        />
      ))}
      <span aria-hidden="true" className="map-pulse" style={{ left: center.x, top: center.y }} />
      <svg aria-hidden="true" className="map-lines" fill="none" strokeLinecap="round" style={botTokens(headColor)}>
        {lines.map((line, index) => {
          const ends = trimmed(
            at.get(line.from),
            at.get(line.to),
            line.from === everyone[0]?.slug,
            line.to === everyone[0]?.slug,
          );
          if (!ends) return null;
          return (
            <path
              key={line.id}
              data-line={line.id}
              data-kind={line.kind}
              data-draw="true"
              pathLength={1}
              d={`M ${ends[0].x} ${ends[0].y} L ${ends[1].x} ${ends[1].y}`}
              strokeWidth={line.kind === "a-lot" ? 3.5 : 2}
              className={clsx("kin-map-line", line.lead ? "stroke-bot" : "stroke-line-strong")}
              style={{ ["--kin-line-delay" as string]: `${Math.min(index, 8) * 60 + 240}ms` }}
              opacity={line.dim ? 0.3 : 1}
            />
          );
        })}
      </svg>
      {lines.map((line) => {
        const ends = trimmed(
          at.get(line.from),
          at.get(line.to),
          line.from === everyone[0]?.slug,
          line.to === everyone[0]?.slug,
        );
        if (!ends) return null;
        return (
          <span key={line.id} style={line.lead ? botTokens(headColor) : undefined}>
            {!line.dim && line.kind !== "reports" && (
              <span
                aria-hidden="true"
                className="map-spark"
                style={{ offsetPath: `path("M ${ends[0].x} ${ends[0].y} L ${ends[1].x} ${ends[1].y}")` }}
              />
            )}
            {line.chip && (
              <span
                key={line.count}
                data-chip={line.id}
                className="kin-map-chip map-chip"
                data-lead={line.lead ? "" : undefined}
                style={{
                  left: (ends[0].x + ends[1].x) / 2,
                  top: (ends[0].y + ends[1].y) / 2,
                  opacity: line.dim ? 0.3 : 1,
                }}
              >
                ⇆ {line.count}
              </span>
            )}
          </span>
        );
      })}
      {everyone.map((bot, index) => (
        <div
          key={bot.slug}
          className="map-place"
          data-center={index === 0 ? "" : undefined}
          style={{ left: places[index]!.x, top: places[index]!.y, "--i": index } as CSSProperties}
        >
          <BotNode
            bot={bot}
            lead={model.leads.includes(bot)}
            big={index === 0}
            fixed
            selected={selected === bot.slug}
            faded={
              active !== null &&
              active !== bot.slug &&
              lines.length > 0 &&
              !lines.some((line) => !line.dim && (line.from === bot.slug || line.to === bot.slug))
            }
            tip={hovered === bot.slug ? tipOf(edgesOf(edges, bot.slug), nameOf) : null}
            handlers={handlers}
          />
        </div>
      ))}
      <MapLegend color={headColor} reports={false} />
    </div>
  );
}

type Point = { x: number; y: number };
/** The stretch between two faces, with neither of them crossed. */
function trimmed(a: Point | undefined, b: Point | undefined, aLead: boolean, bLead: boolean): [Point, Point] | null {
  if (!a || !b) return null;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const from = aLead ? REACH.lead : REACH.bot;
  const to = bLead ? REACH.lead : REACH.bot;
  if (length < from + to + 12) return null;
  const at = (distance: number) => ({
    x: Math.round(a.x + ((b.x - a.x) / length) * distance),
    y: Math.round(a.y + ((b.y - a.y) / length) * distance),
  });
  return [at(from), at(length - to)];
}
