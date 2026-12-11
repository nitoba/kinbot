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
  selected,
  faded,
  tip,
  handlers,
}: {
  bot: Bot;
  lead?: boolean;
  /** The small form in the "No section" strip. */
  compact?: boolean;
  selected: boolean;
  faded: boolean;
  /** "14 with Atlas · 3 with Pesquisa", shown while the pointer is on the bot. */
  tip: string | null;
  handlers: NodeHandlers;
}) {
  const status = useApp(() => botStatus(bot));
  const dot = STATUS_DOT[status];
  const size = compact ? 22 : lead ? 64 : 48;
  return (
    <div className={clsx("relative max-w-full", faded && "opacity-30 transition-opacity")} style={botTokens(bot.color)}>
      <button
        type="button"
        data-bot={bot.slug}
        aria-pressed={selected}
        draggable={!lead}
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
        className={clsx(
          "relative z-10 rounded-xl text-center transition-colors focus-visible:outline-2 focus-visible:outline-focus",
          compact
            ? "flex max-w-full items-center gap-2 px-2 py-1"
            : "flex w-[132px] flex-col items-center gap-1.5 px-1 py-2",
          !lead && "cursor-grab active:cursor-grabbing",
          selected ? "bg-bot-bg" : "hover:bg-hover",
        )}
      >
        <span
          data-map-face={bot.slug}
          className={clsx(
            "relative grid place-items-center rounded-full",
            !compact && "p-1.5",
            (lead || selected) && !compact && "ring-2 ring-bot-ring bg-bot-bg",
          )}
        >
          <StatusFace bot={bot} status={faceStatusOf(status)} size={size} threadId={bot.mainThreadId} still />
          {dot && !compact && (
            <span
              role="img"
              aria-label={dot.label}
              className={clsx("absolute right-0 bottom-0 size-3 rounded-full ring-2 ring-chat", dot.className)}
            />
          )}
        </span>
        <span
          className={clsx(
            "font-display font-semibold",
            compact ? "min-w-0 truncate text-[12.5px] text-fg" : "line-clamp-2 max-w-full break-words",
            !compact && (lead ? "text-[16px] leading-5" : "text-[14px] leading-4"),
          )}
        >
          {bot.name}
        </span>
        {!compact &&
          (lead ? (
            <span className="flex max-w-full items-center gap-1.5">
              <span className="shrink-0 rounded-md bg-bot-bg px-2 py-0.5 text-[11.5px] font-medium text-bot-text">
                {t("words.lead")}
              </span>
              {bot.label && <span className="min-w-0 truncate text-[11.5px] text-muted">{bot.label}</span>}
            </span>
          ) : (
            bot.label && <span className="max-w-[108px] truncate text-[11.5px] text-text-subtle">{bot.label}</span>
          ))}
      </button>
      {tip && (
        <span
          role="tooltip"
          className="pointer-events-none absolute top-full left-1/2 z-30 mt-1 w-max max-w-[260px] -translate-x-1/2 rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-[12px] text-muted shadow-lg"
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
