// The row of bot faces at the top of the phone sheet ("Switching bot", frame RJavt). The faces are the sidebar's bots in its
// order; the one you are looking at sits on a tile with its name in its colour. Tapping a face shows that bot's chats in the
// sheet, without leaving the chat you are in: the sheet takes the bot's colour, and picking a chat is what changes bot.
import { clsx } from "clsx";
import { useEffect, useMemo, useRef } from "react";
import { botTextColor } from "../../lib/character";
import { ROSTER_SPOKEN, rosterState } from "../../lib/kinbot/sidebar";
import type { Bot } from "../../lib/types";
import { RosterFace } from "./RosterFace";
import { useRosters } from "./useRosters";
import { t } from "../../lib/i18n";

export function BotStrip({
  bots,
  viewing,
  openSlug,
  onView,
}: {
  bots: readonly Bot[];
  /** The bot whose chats the sheet shows. */
  viewing: string;
  /** The bot whose chat is open behind the sheet. */
  openSlug: string;
  onView: (bot: Bot) => void;
}) {
  const rosters = useRosters(bots, openSlug);
  const row = useRef<HTMLDivElement>(null);
  const names = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot.name])), [bots]);
  // A long row of bots keeps the one you are on in view.
  useEffect(() => {
    const tile = [...(row.current?.querySelectorAll<HTMLElement>("button") ?? [])].find(
      (element) => element.dataset.slug === viewing,
    );
    tile?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [viewing]);
  return (
    <div ref={row} role="group" aria-label={t("words.bots")} className="kin-bot-strip scroll-thin">
      {bots.map((bot) => {
        const roster = rosters[bot.slug];
        const here = bot.slug === viewing;
        const state = roster ? rosterState(roster) : "idle";
        return (
          <button
            key={bot.slug}
            type="button"
            data-slug={bot.slug}
            aria-pressed={here}
            aria-label={`${bot.name}${ROSTER_SPOKEN[state]}`}
            onClick={() => onView(bot)}
            className={clsx("kin-bot-tile", here && "bg-active")}
            data-here={here || undefined}
          >
            {roster ? (
              <RosterFace bot={bot} roster={roster} size={here ? 40 : 36} surface="elevated" />
            ) : (
              <span className="size-9" />
            )}
            <span className="kin-bot-name" style={{ color: botTextColor(bot.color) }} aria-hidden="true">
              {names.get(bot.slug)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
