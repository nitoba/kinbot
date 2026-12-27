import type { ComponentPropsWithoutRef } from "react";
import { Avatar } from "./Avatar";
import { ChevronRightIcon } from "../icons";
import { botTextColor } from "../lib/character";
import { botReferenceKey, openExchange, select, useApp } from "../store";
import type { Bot } from "../lib/types";
import { personIn } from "../lib/kinbot/youMention";
import { t } from "../lib/i18n";

/** Every mention and relationship chip shares one focus ring, visible on both light and dark themes. */
export const MENTION_FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function BotMention({
  bot,
  exchange = false,
  muted = false,
  plain = false,
}: {
  bot: Bot;
  exchange?: boolean;
  muted?: boolean;
  plain?: boolean; /* "@Name" as text, a room's */
}) {
  if (plain)
    return (
      <button
        type="button"
        className={`bot-mention kin-mention rounded-sm hover:underline ${MENTION_FOCUS}`}
        onClick={() => select(botReferenceKey(bot))}
        aria-label={t("mentionUi.openChat", { name: bot.name })}
      >
        @{bot.name}
      </button>
    );
  return (
    <button
      type="button"
      className={`bot-mention inline-flex max-w-full items-baseline gap-1 whitespace-nowrap rounded-md align-baseline font-medium hover:bg-hover hover:underline ${MENTION_FOCUS}`}
      style={muted ? undefined : { color: botTextColor(bot.color) }}
      onClick={() => (exchange ? openExchange(botReferenceKey(bot)) : select(botReferenceKey(bot)))}
      aria-label={
        exchange ? t("mentionUi.openExchange", { name: bot.name }) : t("mentionUi.openChat", { name: bot.name })
      }
    >
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={14} className="self-center" />
      <span className="truncate">{bot.name}</span>
    </button>
  );
}

/**
 * RichMarkdown turns `@Name` into a `bot:<slug>` link. A message that knows the Bots passes this as
 * its `a` component so the link draws as the mention chip (avatar + name) instead of a bare anchor;
 * a room reply used to render `@Max` as plain text for exactly that reason.
 */
export function BotLink({
  href,
  children,
  node,
  plain = false,
  ...rest
}: ComponentPropsWithoutRef<"a"> & { node?: unknown; plain?: boolean }) {
  const bots = useApp((state) => state.bots);
  const slug = href?.startsWith("bot:") ? decodeURIComponent(href.slice(4)) : null;
  const person = slug && personIn(slug);
  if (person) return <span className="kin-you">@{person}</span>;
  const bot = slug ? Object.values(bots).find((candidate) => candidate.slug === slug) : null;
  if (bot) return <BotMention bot={bot} plain={plain} />;
  return (
    <a {...rest} href={href}>
      {children}
    </a>
  );
}

/**
 * A grouped Bot-to-Bot exchange in the transcript. One peer reads as a single button; several peers
 * keep one mention each, so no Bot is dropped from the summary.
 */
export function BotEvent({ bots, count }: { bots: Bot[]; count: number }) {
  const first = bots[0];
  if (!first) return null;
  const messages = t("did.messagesWith", { count });
  if (bots.length === 1) {
    return (
      <div className="flex justify-center py-2">
        <button
          type="button"
          onClick={() => openExchange(botReferenceKey(first))}
          aria-label={t("mentionUi.openWith", { messages, name: first.name })}
          className={`flex min-h-11 min-w-0 items-center gap-2 rounded-full px-3 text-[12.5px] text-muted hover:bg-hover ${MENTION_FOCUS}`}
        >
          <Avatar shape={first.shape} color={first.color} picture={first.avatarImage} size={20} />
          <span className="min-w-0 truncate">{t("mentionUi.with", { messages, name: first.name })}</span>
          <ChevronRightIcon size={15} className="shrink-0" aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <div className="bot-event fade-up flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-2 py-2 text-center text-[12.5px] text-muted">
      <span>{t("mentionUi.withShort", { messages })}</span>
      {bots.map((bot, index) => (
        <span key={bot.slug} className="inline-flex items-center gap-1.5">
          {index > 0 && <span>{index === bots.length - 1 ? "and" : ","}</span>}
          <BotMention bot={bot} exchange muted />
        </span>
      ))}
    </div>
  );
}
