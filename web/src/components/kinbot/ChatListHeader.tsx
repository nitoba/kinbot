// The top of a bot's chat column (frame 01 · Conversation): the bot's face wearing its status, its name and the
// live line under it ("Busy in another chat"), a ⋯ menu, then New chat in the bot's colour and a search button.
import { clsx } from "clsx";
import {
  EllipsisIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  PanelRightIcon,
  SearchIcon,
  SquarePenIcon,
} from "../../icons";
import { useRef, useState } from "react";
import { openAllChats, openDialog, setDetailsOpen, useApp } from "../../store";
import { botFace, botLine } from "../../lib/kinbot/chatStatus";
import { pausedLine } from "../../lib/kinbot/spend";
import { useBudgetPausedBot } from "../../lib/kinbot/spendHooks";
import type { BotChats } from "../../lib/kinbot/useBotChats";
import type { Bot } from "../../lib/types";
import { Menu, type MenuItem } from "../ui";
import { StatusFace } from "./StatusFace";
import { Spinner } from "./Shimmer";
import { t } from "../../lib/i18n";

const DOT = {
  working: "bg-success",
  waiting: "bg-warn",
  failed: "bg-danger",
  idle: "bg-text-subtle",
} as const;
const TEXT = {
  working: "text-success-text",
  waiting: "text-warn-text",
  failed: "text-danger-text",
  idle: "text-text-subtle",
} as const;

export function ChatListHeader({ bot, chats }: { bot: Bot; chats: BotChats }) {
  const detailsOpen = useApp((state) => state.detailsOpen);
  // A bot its cap holds says so, in place of "Ready when you are".
  const line = pausedLine(useBudgetPausedBot(bot.slug)) ?? botLine(chats.lives, chats.selected);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const items: MenuItem[] = [
    {
      label: detailsOpen ? t("chatHead.hideDetails") : t("chatHead.detailsFor", { name: bot.name }),
      icon: <PanelRightIcon size={14} />,
      onSelect: () => setDetailsOpen(!detailsOpen),
    },
    {
      label: t("words.openComputer"),
      icon: <MonitorIcon size={14} />,
      onSelect: () => openDialog({ kind: "computer", slug: bot.slug }),
    },
    { label: t("words.allChats"), icon: <MessageSquareTextIcon size={14} />, onSelect: openAllChats },
  ];
  return (
    <header className="kin-list-head kin-lit flex flex-col gap-3 px-3 pt-3 pb-2">
      <div className="flex items-start gap-3">
        <StatusFace bot={bot} status={botFace(chats.lives)} size={52} badgeSilent />
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 className="font-display truncate text-[18px] leading-6 font-semibold text-fg">{bot.name}</h2>
          <p
            role="status"
            aria-live="polite"
            className={clsx("flex items-center gap-1.5 text-[12.5px] leading-5", TEXT[line.tone])}
          >
            <span aria-hidden="true" className={clsx("kin-dot size-1.5 shrink-0 rounded-full", DOT[line.tone])} />
            <span key={line.text} className="kin-swap truncate">
              {line.text}
            </span>
          </p>
        </div>
        <button
          ref={menuButton}
          type="button"
          aria-label={t("chatHead.more", { name: bot.name })}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setMenu(menu ? null : { x: box.left, y: box.bottom + 4 });
          }}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg"
        >
          <EllipsisIcon size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void chats.startChat()}
          disabled={chats.creating || !chats.canCreate}
          className="flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg bg-bot px-3 text-[13px] font-semibold text-on-bot disabled:opacity-50"
        >
          {chats.creating ? <Spinner size={13} /> : <SquarePenIcon size={14} aria-hidden="true" />} {t("words.newChat")}
        </button>
        <button
          type="button"
          aria-label={t("words.searchChats")}
          title={t("words.searchChats")}
          onClick={() => openDialog("search")}
          className="grid size-9 shrink-0 place-items-center rounded-lg bg-fill-1 text-muted hover:bg-hover hover:text-fg"
        >
          <SearchIcon size={15} aria-hidden="true" />
        </button>
      </div>
      {menu && <Menu items={items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </header>
  );
}
