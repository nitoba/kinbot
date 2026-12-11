// One bot on the org chart (delivery 7): its face in a ring, its name and what it is. A lead is larger and wears a
// "Lead" pill. Hover and focus light up its lines, a click pins it and fills the side panel, and a bot that isn't a
// lead can be dragged into a section. Colours come from the bot's own tokens (`botTokens`), never inline.
import type { DragEvent } from "react";
import { clsx } from "clsx";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { TalkEdge } from "../../lib/kinbot/botTalk";
import type { Bot } from "../../lib/types";
import { botStatus, useApp, type BotStatus } from "../../store";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { StatusFace } from "./StatusFace";
import { t } from "../../lib/i18n";

// Working, waiting and failed are the face's badge now (StatusFace); unread has none and keeps its dot.
const STATUS_DOT: Partial<Record<BotStatus, { label: string; className: string }>> = {
  unread: {
    get label() {
      return t("words.unread");
    },
    className: "bg-focus",
  },
};

export type NodeHandlers = {
  onPick: (slug: string) => void;
  onHover: (slug: string | null) => void;
  onDragStart: (slug: string, event: DragEvent) => void;
  onDragEnd: () => void;
};

export function BotNode({
  bot,
  lead = false,
  compact = false,
  big = false,
  fixed = false,
  selected,
  faded,
  tip,
  handlers,
}: {
  bot: Bot;
  lead?: boolean;
  /** The small form in the "No section" strip. */
  compact?: boolean;
  /** The one in the middle of the orbit. */
  big?: boolean;
  /** It has nowhere to be dragged to. */
  fixed?: boolean;
  selected: boolean;
  faded: boolean;
  /** "14 with Atlas · 3 with Pesquisa", shown while the pointer is on the bot. */
  tip: string | null;
  handlers: NodeHandlers;
}) {
  const status = useApp(() => botStatus(bot));
  const dot = STATUS_DOT[status];
  const size = compact ? 28 : big ? 104 : lead ? 72 : fixed ? 72 : 56;
  return (
    <div className={clsx("map-node-box", faded && "opacity-30")} style={botTokens(bot.color)}>
      <button
        type="button"
        data-bot={bot.slug}
        aria-pressed={selected}
        draggable={!lead && !fixed}
        onClick={() => handlers.onPick(bot.slug)}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") handlers.onHover(bot.slug);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") handlers.onHover(null);
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) handlers.onHover(bot.slug);
        }}
        onBlur={() => handlers.onHover(null)}
        onDragStart={(event) => handlers.onDragStart(bot.slug, event)}
        onDragEnd={handlers.onDragEnd}
        data-compact={compact ? "" : undefined}
        data-lead={lead ? "" : undefined}
        className={clsx("map-node", !lead && !fixed && "cursor-grab active:cursor-grabbing")}
      >
        <span data-map-face={bot.slug} className="map-node-face">
          <StatusFace bot={bot} status={faceStatusOf(status)} size={size} threadId={bot.mainThreadId} still={!big} />
          {dot && !compact && (
            <span
              role="img"
              aria-label={dot.label}
              className={clsx("absolute right-1 bottom-1 size-3 rounded-full ring-2 ring-chat", dot.className)}
            />
          )}
        </span>
        <span className="map-node-name">{bot.name}</span>
        {!compact && (lead || bot.label) && (
          <span className="map-node-sub">
            {lead && <span className="map-node-lead">{t("words.lead")}</span>}
            {bot.label && <span className="min-w-0 truncate">{bot.label}</span>}
          </span>
        )}
      </button>
      {tip && (
        <span
          role="tooltip"
          className="map-node-tip"
        >
          <span className="font-display font-semibold text-bot-text">{bot.name}</span> {tip}
        </span>
      )}
    </div>
  );
}

/** The one line a hovered bot says about its pairs: "14 with Atlas · 3 with Pesquisa". */
export function tipOf(edges: (TalkEdge & { other: string })[], nameOf: (slug: string) => string): string | null {
  if (!edges.length) return null;
  return edges
    .slice(0, 4)
    .map((edge) => t("map.countWith", { count: edge.count, name: nameOf(edge.other) }))
    .join(" · ");
}
