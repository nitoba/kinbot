// The shared blocks of the Home page: the face, the panel shell, Continue where you left off, the bot cards, the crew
// and the first-time welcome. The panels (HomePanels.tsx), the timeline (HomeToday.tsx) and the usage bars
// (HomeUsage.tsx) are drawn from `HomeModel` too; none reads the store but the faces of a bot (they read its main thread).
import { clsx } from "clsx";
import { ChevronRightIcon, PencilIcon, PlusIcon } from "../../icons";
import { useState, type ReactNode, type Ref } from "react";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { HomeBot, HomeChat, HomeModel, LineTone, Mood } from "../../lib/kinbot/home";
import type { Bot } from "../../lib/types";
import { botStatus, useApp } from "../../store";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { ActivityAvatar } from "../ActivityAvatar";
import { HoldButton, Menu, Pill, type MenuPoint } from "../ui";
import { InlineRename, TitleMark, useRename } from "./ChatRename"; // (#293) Rename a chat from Home too
import { ScenePage } from "./Scene";
import { StatusFace } from "./StatusFace";

/**
 * A bot's face. The badge says what the bot is doing: working "…", waiting for you (the amber hand), asleep, failed.
 * A face for a bot (`live`: the cards and the crew) reads its main thread, so it can sleep, fail and cheer too, and acts
 * out any work in the full working pose: the engine's folded effects shrink the body to a dot. A chat row's face only
 * acts out the chat's mood.
 */
export function Face({
  bot,
  mood = "idle",
  size,
  badge = true,
  live = false,
  threadId,
}: {
  bot: Bot;
  mood?: Mood;
  size: number;
  badge?: boolean;
  live?: boolean;
  /** A chat row's thread, so its face cheers only for a run that completed. */
  threadId?: string;
}) {
  const own = useApp((s) => (live ? botStatus(bot, s) : null));
  if (live && bot.mainThreadId)
    return (
      <ActivityAvatar
        threadId={bot.mainThreadId}
        status={mood === "idle" ? own : mood}
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={size}
        badge={badge}
        workPose
      />
    );
  return <StatusFace bot={bot} status={faceStatusOf(mood)} size={size} badge={badge} threadId={threadId} />;
}

export const botName = (bot: Bot) => (
  <span className="font-display font-semibold text-bot-text" style={botTokens(bot.color)}>
    {bot.name}
  </span>
);

/** The colour of a status line: amber when it waits on you, the bot's own colour while it works, quiet otherwise. */
export const TONE: Record<LineTone, string> = { warn: "text-warn-text", live: "kin-bot-live", muted: "text-muted" };

/** A panel of the page: a title with its count, a link at the right, and the body. */
export function Panel({
  title,
  count,
  tone,
  aside,
  children,
  className,
  ref,
  ...rest
}: {
  ref?: Ref<HTMLElement>;
  title: string;
  /** The small pill after the title: how many. */
  count?: ReactNode;
  /** `warn`: something waits on you (amber). */
  tone?: "warn";
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  return (
    <section {...rest} ref={ref} aria-label={title} className={clsx("home-panel", className)}>
      <div className="home-panel-head">
        <h2 className="home-panel-title">{title}</h2>
        {count !== undefined && (
          <span key={String(count)} className="home-count kin-count" data-tone={tone}>
            {count}
          </span>
        )}
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  );
}

/** "See all ›": a link-shaped button at the right of a panel's title. */
export function SeeAll({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="home-seeall">
      {label}
      <ChevronRightIcon size={14} aria-hidden="true" />
    </button>
  );
}

/** The bot's main conversation keeps its name; any other chat can be renamed from its row. */
const renamable = (chat: HomeChat) => chat.threadId !== chat.bot.mainThreadId;

export function RecentChats({
  chats,
  onOpen,
  onSeeAll,
}: {
  chats: readonly HomeChat[];
  onOpen: (chat: HomeChat) => void;
  onSeeAll: () => void;
}) {
  const rename = useRename();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ chat: HomeChat; x: number; y: number } | null>(null);
  return (
    <Panel
      title={t("home.recent.title")}
      aside={<SeeAll label={t("home.seeAllChats")} onClick={onSeeAll} />}
      className="min-w-0"
    >
      {chats.length === 0 ? (
        <p className="py-3 text-[13px] text-muted">{t("home.recent.empty")}</p>
      ) : (
        <ul className="-mx-1.5 flex flex-col">
          {chats.map((chat) => (
            <li
              key={chat.threadId}
              className="home-chat-item"
              data-renaming={renaming === chat.threadId ? "" : undefined}
            >
              {renaming === chat.threadId ? (
                <div className="home-chat" style={botTokens(chat.bot.color)} data-editing="">
                  <Face bot={chat.bot} mood={chat.mood} size={36} threadId={chat.threadId} />
                  <span className="min-w-0 flex-1">
                    <InlineRename
                      value={chat.title}
                      label={t("chatName.renameNamed", { title: chat.title })}
                      onDone={(next) => {
                        setRenaming(null);
                        if (next !== null) rename(chat.threadId, chat.title, next);
                      }}
                    />
                    <span className="block truncate text-[12.5px] text-muted">
                      {chat.bot.name} · {t("chatName.renaming")}
                    </span>
                  </span>
                </div>
              ) : (
                <>
                  <HoldButton
                    type="button"
                    data-recent={chat.threadId}
                    style={botTokens(chat.bot.color)}
                    onClick={() => onOpen(chat)}
                    onMenu={(point: MenuPoint) => {
                      if (!renamable(chat)) return;
                      point.preventDefault();
                      setMenu({ chat, x: point.clientX, y: point.clientY });
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "F2" && renamable(chat)) {
                        event.preventDefault();
                        setRenaming(chat.threadId);
                      }
                    }}
                    className="home-chat"
                  >
                    <Face bot={chat.bot} mood={chat.mood} size={36} threadId={chat.threadId} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="block min-w-0 truncate text-[14.5px] font-medium"
                          onDoubleClick={() => renamable(chat) && setRenaming(chat.threadId)}
                        >
                          {chat.title}
                        </span>
                        {renamable(chat) && <TitleMark threadId={chat.threadId} />}
                      </span>
                      <span className="kf-meta flex min-w-0 items-center gap-1.5 text-[12.5px]">
                        {/* The name stays on one line; a long preview is what gets cut. */}
                        <span className="max-w-[45%] shrink-0 truncate whitespace-nowrap">{botName(chat.bot)}</span>
                        <span key={chat.line} className={clsx("kin-swap min-w-0 truncate", TONE[chat.tone])}>
                          · {chat.line}
                        </span>
                      </span>
                    </span>
                    <span className="home-chat-time tabular shrink-0 text-[12.5px] text-muted">{chat.time}</span>
                  </HoldButton>
                  {renamable(chat) && (
                    <button
                      type="button"
                      className="home-chat-pencil"
                      aria-label={t("chatName.renameNamed", { title: chat.title })}
                      title={t("words.rename")}
                      onClick={() => setRenaming(chat.threadId)}
                    >
                      <PencilIcon size={14} aria-hidden="true" />
                    </button>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t("words.rename"),
              icon: <PencilIcon size={14} />,
              detail: t("chatName.key"),
              onSelect: () => setRenaming(menu.chat.threadId),
            },
          ]}
        />
      )}
    </Panel>
  );
}

export function BotCards({
  bots,
  narrow,
  onOpen,
  onMap,
  onNew,
}: {
  bots: readonly HomeBot[];
  narrow: boolean;
  onOpen: (bot: Bot) => void;
  onMap: () => void;
  onNew: () => void;
}) {
  return (
    <section aria-label={t("home.bots.title")} className="home-bots flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="home-panel-title flex-1">{t("home.bots.title")}</h2>
        <SeeAll label={narrow ? t("home.mapShort") : t("home.botMap")} onClick={onMap} />
      </div>
      <ul
        className={clsx(
          "grid gap-3",
          narrow
            ? clsx("max-sm:gap-2.5", bots.length > 1 && "kin-three")
            : "grid-cols-[repeat(auto-fit,minmax(150px,1fr))]",
          bots.length === 1 && "!grid-cols-2",
        )}
      >
        {bots.map((card) => (
          // The colour is on the item too: the glow of a working bot is drawn behind its card, which clips.
          <li key={card.bot.slug} style={botTokens(card.bot.color)}>
            <button
              type="button"
              data-bot={card.bot.slug}
              data-state={card.mood}
              style={botTokens(card.bot.color)}
              onClick={() => onOpen(card.bot)}
              className="home-bot kin-lift"
            >
              <Face bot={card.bot} mood={card.mood} size={narrow ? 54 : 66} live />
              <span className="block max-w-full truncate text-[15px]">{botName(card.bot)}</span>
              <span
                key={card.line}
                data-tone={card.tone}
                className={clsx("kin-swap block max-w-full truncate text-[12.5px]", TONE[card.tone])}
              >
                {narrow ? t(`home.bot.short.${card.mood}`) : card.line}
              </span>
            </button>
          </li>
        ))}
        {/* One bot only: its card and the invitation to make another share the row. */}
        {bots.length === 1 && (
          <li>
            <button type="button" data-new-bot="" onClick={onNew} className="home-bot home-bot-new kin-lift">
              <span className="home-new-plus" aria-hidden="true">
                <PlusIcon size={18} />
              </span>
              <span className="block max-w-full truncate text-[15px]">{t("home.bots.new")}</span>
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** The crew beside the greeting: three faces at most, the one that most needs you large in the middle. */
export function Crew({ crew, narrow = false }: { crew: HomeModel["crew"]; narrow?: boolean }) {
  if (!crew.length) return null;
  const faces = [crew[1], crew[0], crew[2]].filter((member) => member !== undefined);
  return (
    <span className="home-crew" aria-hidden="true">
      {faces.map(({ bot, mood }, index) => (
        // Each face lies over the next one, so no badge (bottom right) is ever under a face.
        <span key={bot.slug} data-lead={bot === crew[0]!.bot || undefined} style={{ zIndex: faces.length - index }}>
          <Face bot={bot} mood={mood} size={bot === crew[0]!.bot ? (narrow ? 56 : 84) : narrow ? 36 : 54} live />
        </span>
      ))}
    </span>
  );
}

/** No bot yet: what to do, and the way to make the first one ("Home · First time"). */
export function FirstTime({ onCreate }: { onCreate: () => void }) {
  return (
    <ScenePage
      bots={[]}
      mood="happy"
      heading="h1"
      title={t("home.first.title")}
      text={t("home.first.text")}
      className="home-first"
      action={
        <Pill onClick={onCreate} className="home-first-go">
          <PlusIcon size={16} aria-hidden="true" />
          {t("home.first.create")}
        </Pill>
      }
    >
      <p className="mt-3 text-[12.5px] text-muted">{t("home.first.note")}</p>
    </ScenePage>
  );
}
