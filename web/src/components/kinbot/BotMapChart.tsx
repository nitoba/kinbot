// The org chart (delivery 7): leads on top, each team in a dashed section box below, the bots with no team in a
// strip at the bottom, and the lines between them in one SVG over it all. Faces are measured, lines are drawn by
// `lib/kinbot/botMapLayout.ts`, and a count sits on each line that talked. Dragging a bot onto a section moves it; "Edit
// sections" adds, reorders and deletes sections.
import { useLayoutEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { clsx } from "clsx";
import { ArrowLeftIcon, ArrowRightIcon, PlusIcon, TrashIcon } from "../../icons";
import type { BotMapModel, Team } from "../../lib/kinbot/botMap";
import { chipPoints, linePath, type MapLine, type Spot } from "../../lib/kinbot/botMapLayout";
import { botTokens } from "../../lib/kinbot/botTokens";
import { edgesOf, type TalkEdge } from "../../lib/kinbot/botTalk";
import type { Bot } from "../../lib/types";
import { BotNode, tipOf, type NodeHandlers } from "./BotMapNode";
import { t } from "../../lib/i18n";

/** One face's place, relative to the chart; empty until measured. */
type Spots = Map<string, Spot>;

const sameSpots = (a: Spots, b: Spots) =>
  a.size === b.size &&
  [...a].every(([slug, spot]) => {
    const other = b.get(slug);
    return (
      other &&
      other.x === spot.x &&
      other.top === spot.top &&
      other.bottom === spot.bottom &&
      other.foot === spot.foot &&
      other.box === spot.box &&
      other.label?.left === spot.label?.left &&
      other.label?.right === spot.label?.right &&
      other.label?.top === spot.label?.top &&
      other.label?.bottom === spot.label?.bottom
    );
  });

export type SectionEdit = {
  add: (name: string) => void;
  move: (name: string, offset: -1 | 1) => void;
  remove: (name: string) => void;
};

export function BotMapChart({
  model,
  lines,
  edges,
  active,
  selected,
  editing,
  narrow,
  nameOf,
  headColor,
  onPick,
  onHover,
  onMove,
  edit,
}: {
  model: BotMapModel;
  lines: MapLine[];
  edges: TalkEdge[];
  /** The bot whose lines are lit: hovered, else pinned. */
  active: string | null;
  selected: string | null;
  editing: boolean;
  narrow: boolean;
  nameOf: (slug: string) => string;
  /** The lead's colour, for the lines that leave it. */
  headColor: string | undefined;
  onPick: (slug: string) => void;
  onHover: (slug: string | null) => void;
  onMove: (slug: string, section: string | null) => void;
  edit: SectionEdit;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [spots, setSpots] = useState<Spots>(() => new Map());
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  // Everything that moves a face: who is where, whether sections are being edited, the width class.
  const layout = [
    ...model.leads.map((bot) => bot.slug),
    "|",
    ...model.teams.flatMap((team) => [`#${team.name}`, ...team.bots.map((bot) => bot.slug)]),
    "|",
    ...model.unsectioned.map((bot) => bot.slug),
    editing,
    narrow,
  ].join(",");
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element || !layout) return; // `layout` is what moved a face: measuring again is the point
    const measure = () => {
      const base = element.getBoundingClientRect();
      const next: Spots = new Map();
      for (const face of element.querySelectorAll<HTMLElement>("[data-map-face]")) {
        const rect = face.getBoundingClientRect();
        // The whole bot, its caption included: a line down from it starts under the caption, not across it.
        const whole = (face.closest("[data-bot]") ?? face).getBoundingClientRect();
        // Its section's top border and the name on it: lines and counts keep to the gap above, and around the name.
        const section = face.closest("section");
        const name = section?.querySelector("[data-section-label]")?.getBoundingClientRect();
        next.set(face.dataset.mapFace!, {
          x: rect.left - base.left + rect.width / 2,
          top: rect.top - base.top,
          bottom: rect.bottom - base.top,
          foot: Math.max(rect.bottom, whole.bottom) - base.top,
          ...(section ? { box: section.getBoundingClientRect().top - base.top } : {}),
          ...(name
            ? {
                label: {
                  left: name.left - base.left,
                  right: name.right - base.left,
                  top: name.top - base.top,
                  bottom: name.bottom - base.top,
                },
              }
            : {}),
        });
      }
      setSpots((previous) => (sameSpots(previous, next) ? previous : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const section of element.querySelectorAll("section")) observer.observe(section);
    return () => observer.disconnect();
  }, [layout]);

  const others = [...spots.values()];
  // The busiest lines take their places first.
  const chips = chipPoints(
    lines.toReversed().flatMap((line) => {
      const from = spots.get(line.from);
      const to = spots.get(line.to);
      return line.chip && from && to ? [{ id: line.id, from, to }] : [];
    }),
    others,
  );

  const handlers: NodeHandlers = {
    onPick,
    onHover: (slug) => {
      setHovered(slug);
      onHover(slug);
    },
    onDragStart: (slug, event: DragEvent) => {
      event.dataTransfer?.setData("text/plain", slug);
      setDragging(slug);
    },
    onDragEnd: () => {
      setDragging(null);
      setOver(null);
    },
  };
  const node = (bot: Bot, extra: { lead?: boolean; compact?: boolean } = {}) => (
    <BotNode
      key={bot.slug}
      bot={bot}
      lead={extra.lead}
      compact={extra.compact}
      selected={selected === bot.slug}
      faded={
        active !== null &&
        active !== bot.slug &&
        !lines.some((line) => !line.dim && (line.from === bot.slug || line.to === bot.slug))
      }
      tip={hovered === bot.slug ? tipOf(edgesOf(edges, bot.slug), nameOf) : null}
      handlers={handlers}
    />
  );

  /** A section (or the strip) takes a dragged bot: `target` is its name, or null for no section. */
  const drop = (target: string | null) => ({
    onDragOver: (event: DragEvent) => {
      if (!dragging) return;
      event.preventDefault();
      setOver(target ?? "");
    },
    onDragLeave: () => setOver((current) => (current === (target ?? "") ? null : current)),
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      const slug = dragging ?? event.dataTransfer?.getData("text/plain");
      setDragging(null);
      setOver(null);
      if (slug) onMove(slug, target);
    },
  });

  const teamBox = (team: Team, index: number) => {
    const name = team.name!;
    return (
      <section
        key={name}
        aria-label={name}
        data-team={name}
        data-over={over === name || undefined}
        {...drop(name)}
        className={clsx(
          "relative rounded-2xl border border-dashed px-3 pt-5 pb-3 transition-colors",
          over === name ? "border-focus bg-hover" : "border-line-strong",
          narrow && "w-full",
        )}
      >
        <div data-section-label className="absolute -top-3 left-4 z-[2] flex items-center gap-1 bg-chat px-2">
          <h2 className="text-[11.5px] font-semibold text-muted">{name}</h2>
          {editing && (
            <span className="flex items-center">
              <button
                type="button"
                aria-label={t("map.earlier", { name })}
                disabled={index === 0}
                onClick={() => edit.move(name, -1)}
                className="grid size-5 place-items-center rounded text-muted hover:bg-hover disabled:opacity-30"
              >
                <ArrowLeftIcon size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t("map.later", { name })}
                onClick={() => edit.move(name, 1)}
                className="grid size-5 place-items-center rounded text-muted hover:bg-hover"
              >
                <ArrowRightIcon size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t("map.delete", { name })}
                onClick={() => edit.remove(name)}
                className="grid size-5 place-items-center rounded text-danger-text hover:bg-hover"
              >
                <TrashIcon size={12} aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
        {team.bots.length ? (
          <div className="flex flex-wrap justify-center gap-1">{team.bots.map((bot) => node(bot))}</div>
        ) : (
          <p className="px-6 py-8 text-center text-[12px] text-text-subtle">{t("map.dragHere")}</p>
        )}
      </section>
    );
  };

  return (
    <div
      ref={stage}
      className="relative mx-auto w-full max-w-[1100px] px-1 pt-2 pb-4"
      data-layout={narrow ? "narrow" : "wide"}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1] size-full overflow-visible"
        fill="none"
        strokeLinecap="round"
        style={botTokens(headColor)}
      >
        {lines.map((line, index) => {
          const from = spots.get(line.from);
          const to = spots.get(line.to);
          if (!from || !to) return null;
          const strong = line.kind === "a-lot";
          // A solid line draws itself in, once, from the upper bot down; a dashed one fades in (a dash pattern can't be
          // drawn along its length). Both run from the stylesheet when the line first shows.
          const solid = line.kind !== "reports" && line.lead;
          return (
            <path
              key={line.id}
              data-line={line.id}
              data-kind={line.kind}
              data-lead={line.lead || undefined}
              data-draw={solid || undefined}
              pathLength={solid ? 1 : undefined}
              d={linePath(from, to, others)}
              strokeWidth={strong ? 3.5 : line.kind === "talked" ? 2 : 1.25}
              strokeDasharray={line.kind === "reports" ? "4 5" : line.lead ? undefined : "6 4"}
              className={clsx(
                "kin-map-line",
                line.lead && line.kind !== "reports" ? "stroke-bot" : "stroke-line-strong",
                "transition-opacity",
              )}
              style={{ ["--kin-line-delay" as string]: `${Math.min(index, 8) * 40}ms` }}
              opacity={line.dim ? 0.3 : line.kind === "reports" ? 0.8 : 1}
            />
          );
        })}
      </svg>
      {lines.map((line, index) => {
        const point = chips.get(line.id);
        if (!point) return null;
        return (
          // Keyed on the count: a new number is a new element, and it pops (screens.css).
          <span
            key={`${line.id}:${line.count}`}
            data-chip={line.id}
            aria-label={`${line.count} ${line.count === 1 ? "exchange" : "exchanges"}`}
            className={clsx(
              "kin-map-chip pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-surface-raised px-2 font-mono text-[11px] leading-[20px] tabular",
              line.lead ? "border-bot-ring text-bot-text" : "border-line text-muted",
              line.dim && "opacity-30",
            )}
            style={{
              ...(line.lead ? botTokens(headColor) : {}),
              ["--kin-line-delay" as string]: `${Math.min(index, 8) * 40}ms`,
              left: point.x,
              top: point.y,
            }}
          >
            ⇆ {line.count}
          </span>
        );
      })}

      {model.leads.length > 0 && (
        <div className="mb-14 flex flex-wrap justify-center gap-10" data-row="leads">
          {model.leads.map((bot) => node(bot, { lead: true }))}
        </div>
      )}
      <div
        className={clsx("mb-6 flex justify-center gap-6", narrow ? "flex-col" : "flex-wrap items-start")}
        data-row="teams"
      >
        {model.teams.map(teamBox)}
        {editing && <AddSection onAdd={edit.add} />}
      </div>
      {(model.unsectioned.length > 0 || model.teams.length > 0) && (
        <section
          aria-label={t("words.noSection")}
          data-team=""
          data-over={over === "" || undefined}
          {...drop(null)}
          className={clsx(
            "mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-2.5 transition-colors",
            over === "" ? "border-focus bg-hover" : "border-line bg-surface-raised",
          )}
        >
          <h2 className="text-[12px] font-semibold text-muted">{t("words.noSection")}</h2>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {model.unsectioned.map((bot) => node(bot, { compact: true }))}
          </div>
          <p className="ml-auto text-[12px] text-text-subtle">{t("map.dragInto")}</p>
        </section>
      )}
      <Legend color={headColor} />
    </div>
  );
}

function AddSection({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) return;
    onAdd(value);
    setName("");
  };
  return (
    <form
      onSubmit={submit}
      className="flex h-fit items-center gap-2 self-center rounded-xl border border-dashed border-line px-3 py-2"
    >
      <input
        aria-label={t("roomDialog.newSectionName")}
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder={t("map.newSection")}
        className="w-32 bg-transparent text-[13px] outline-none"
        maxLength={60}
      />
      <button
        type="submit"
        aria-label={t("map.addSection")}
        className="grid size-7 place-items-center rounded-lg bg-fill-2 hover:bg-hover"
      >
        <PlusIcon size={14} aria-hidden="true" />
      </button>
    </form>
  );
}

const swatch = (className: string, width: number, dash?: string) => (
  <svg width="28" height="8" aria-hidden="true">
    <line
      x1="2"
      y1="4"
      x2="26"
      y2="4"
      strokeWidth={width}
      strokeLinecap="round"
      strokeDasharray={dash}
      className={className}
    />
  </svg>
);

function Legend({ color }: { color: string | undefined }) {
  return (
    <ul
      aria-label={t("map.legend")}
      className="flex flex-wrap items-center gap-x-5 gap-y-1 px-1 text-[11.5px] text-muted"
    >
      <li className="flex items-center gap-2" style={botTokens(color)}>
        {swatch("stroke-bot", 3.5)}
        {t("map.talkedLot")}
      </li>
      <li className="flex items-center gap-2" style={botTokens(color)}>
        {swatch("stroke-bot", 2)}
        {t("map.talked")}
      </li>
      <li className="flex items-center gap-2">
        {swatch("stroke-line-strong", 1.25, "4 5")}
        {t("map.reports")}
      </li>
    </ul>
  );
}
