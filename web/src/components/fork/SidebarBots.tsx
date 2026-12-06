// fork: the expanded sidebar's BOTS list (Guide · Sidebar): one row per bot with its face (and status badge), its name and
// the live line from lib/fork/sidebar.ts, a count bubble, then "New bot". The section folds with an animation, and a row
// arrives once. Threebot's roster rows, kept for the phone's full-screen list, stay in Sidebar.tsx.
import { useMemo, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { ChevronDown, Ellipsis, Plus } from "lucide-react";
import { botStatus, openDialog, select, useApp } from "../../store";
import { botRole } from "../../lib/botRoles";
import { enterOnce } from "../../lib/fork/enter";
import { rosterBubble, rosterLine, rosterOf, type RosterTone } from "../../lib/fork/sidebar";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { HoldButton, type MenuPoint } from "../ui";
import { useWorkingPhrase } from "./ChatItems";
import { ShimmerText } from "./Shimmer";
import { useNow } from "./useNeedsYou";

const TONE_CLASS: Record<RosterTone, string> = {
  working: "text-success-text",
  waiting: "text-warn-text",
  failed: "text-danger-text",
  sleeping: "text-text-subtle",
  idle: "text-text-subtle",
};

const FOLDED_KEY = "kinbot.sidebar.folded";
const readFolded = (): Record<string, boolean> => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, boolean>) : {};
  } catch {
    return {};
  }
};

/** Whether a section is open, kept on this device like the sidebar's own width; a section starts open. */
export function useFolded(key: string): [boolean, () => void] {
  const [folded, setFolded] = useState(() => readFolded()[key] === true);
  const toggle = () =>
    setFolded((current) => {
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify({ ...readFolded(), [key]: !current }));
      } catch {
        // private mode: the fold still works, it just is not remembered
      }
      return !current;
    });
  return [!folded, toggle];
}

/** A fold that opens and closes by animation: a grid row from 0fr to 1fr, so the height follows its content. */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="kin-fold" data-open={open} aria-hidden={!open || undefined} inert={!open || undefined}>
      <div className="kin-fold-inner">{children}</div>
    </div>
  );
}

/** A section's header: its name (folds the section) and a "+" at the right. */
export function SectionHeader({
  title,
  count,
  open,
  onToggle,
  addLabel,
  onAdd,
}: {
  title: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  addLabel: string;
  onAdd: () => void;
}) {
  return (
    <div className="kin-section-title group flex h-7 items-center px-2.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={`${title}, ${count} ${count === 1 ? "item" : "items"}`}
        className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-md text-left text-[11px] font-semibold tracking-[0.06em] text-text-subtle uppercase hover:text-fg"
      >
        {title}
        <ChevronDown
          size={11}
          aria-hidden="true"
          className={clsx(
            "kin-section-chevron opacity-0 transition-[opacity,transform] group-focus-within:opacity-100 group-hover:opacity-100",
            !open && "-rotate-90",
          )}
        />
        {!open && (
          <span key={count} className="kin-count tabular text-[11px] font-normal tracking-normal normal-case">
            {count}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onAdd}
        aria-label={addLabel}
        title={addLabel}
        className="grid size-6 place-items-center rounded-md text-text-subtle hover:bg-hover hover:text-fg"
      >
        <Plus size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** One bot. Its line says what the bot is doing (or what waits on you); a change cross-fades. */
export function SidebarBotRow({
  bot,
  selected,
  onMenu,
}: {
  bot: Bot;
  selected: boolean;
  onMenu: (point: MenuPoint, bot: Bot) => void;
}) {
  const status = useApp(() => botStatus(bot));
  const threads = useApp((state) => state.threads);
  const openId = useApp((state) => (selected ? (state.selectedThreadId ?? bot.mainThreadId ?? null) : null));
  // Asleep follows the clock: a minute is as fine as the face's own drowsiness needs.
  const now = useNow(60_000);
  const roster = useMemo(() => rosterOf(bot, threads, openId, now), [bot, threads, openId, now]);
  const watched = roster.only && !roster.only.open ? roster.only.id : "";
  const phrase = useWorkingPhrase(watched, !!watched);
  const line = rosterLine(roster, phrase);
  const bubble = rosterBubble(roster);
  const role = botRole(bot);
  return (
    <div ref={enterOnce} className="kin-bot-row roster-row relative" data-status={status} data-tone={line.tone}>
      <HoldButton
        aria-label={`Chat with ${bot.name}${role ? `, ${role.toLowerCase()}` : ""}${status === "unread" ? ", unread" : status === "waiting" ? ", waiting for you" : ""}`}
        aria-description={`${line.text}${bubble ? `. ${bubble.count} ${bubble.tone === "waiting" ? "waiting" : "unread"}` : ""}`}
        aria-current={selected ? "page" : undefined}
        onClick={() => select(bot.slug)}
        onMenu={(point) => onMenu(point, bot)}
        className={clsx(
          "bot-row kin-bot-button flex w-full items-center gap-3 rounded-[10px] px-2 py-[7px] text-left",
          selected ? "bg-active" : "hover:bg-hover",
        )}
        data-selected={selected || undefined}
      >
        <ActivityAvatar
          threadId={bot.mainThreadId}
          status={status}
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={36}
          role={role}
          badge
          badgeSurface="sidebar"
        />
        <span className="min-w-0 flex-1">
          <span className="bot-row-name block truncate text-[13.5px] leading-5 font-medium text-fg">{bot.name}</span>
          <span
            key={`${line.tone}:${line.text}`}
            className={clsx("kin-swap kin-bot-line block truncate text-[12px] leading-[17px]", TONE_CLASS[line.tone])}
          >
            {line.tone === "working" ? <ShimmerText>{line.text}</ShimmerText> : line.text}
          </span>
        </span>
        {bubble && (
          <span
            key={`${bubble.tone}:${bubble.count}`}
            className="kin-count kin-bubble tabular"
            data-tone={bubble.tone}
            aria-hidden="true"
          >
            {bubble.count}
          </span>
        )}
      </HoldButton>
      <button
        type="button"
        aria-label={`Options for ${bot.name}`}
        title={`Options for ${bot.name}`}
        onClick={(event) => onMenu(event, bot)}
        className="kin-row-options absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-sidebar text-muted hover:bg-hover"
      >
        <Ellipsis size={15} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The dashed "+" row at the end of the bots. */
export function NewBotRow() {
  return (
    <button
      type="button"
      onClick={() => openDialog("new-bot")}
      className="kin-add-bot flex w-full items-center gap-3 rounded-[10px] px-2 py-[7px] text-left hover:bg-hover"
    >
      <span className="kin-add-bot-mark grid size-9 shrink-0 place-items-center rounded-full border border-dashed border-line text-text-subtle">
        <Plus size={16} aria-hidden="true" />
      </span>
      <span className="text-[13.5px] text-muted">New bot</span>
    </button>
  );
}

/** The rail's "+": the dashed circle, no label. */
export function NewBotRail() {
  return (
    <button
      type="button"
      onClick={() => openDialog("new-bot")}
      title="New bot"
      aria-label="New bot"
      className="kin-add-bot kin-rail-add grid size-[54px] place-items-center rounded-[14px] hover:bg-hover"
    >
      <span className="kin-add-bot-mark grid size-9 place-items-center rounded-full border border-dashed border-line text-text-subtle">
        <Plus size={16} aria-hidden="true" />
      </span>
    </button>
  );
}

type Group = { name: string; bots: Bot[] };

/**
 * BOTS: the pinned bots (the main bot first), then the bots of each section, all as rows. A named section keeps its
 * title and its menu; one with no name shows its bots as they are.
 */
export function BotsSection({
  pinned,
  groups,
  selected,
  onMenu,
  onSectionMenu,
}: {
  pinned: Bot[];
  groups: Group[];
  selected: string | null;
  onMenu: (point: MenuPoint, bot: Bot) => void;
  onSectionMenu: (point: MenuPoint, name: string) => void;
}) {
  const [open, toggle] = useFolded("bots");
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const total = pinned.length + groups.reduce((sum, group) => sum + group.bots.length, 0);
  const row = (bot: Bot) => <SidebarBotRow key={bot.slug} bot={bot} selected={selected === bot.slug} onMenu={onMenu} />;
  return (
    <section aria-label="Bots" className="kin-bots mb-1">
      <SectionHeader
        title="Bots"
        count={total}
        open={open}
        onToggle={toggle}
        addLabel="New bot"
        onAdd={() => openDialog("new-bot")}
      />
      <Fold open={open}>
        {pinned.map(row)}
        {groups.map((group) => (
          <div key={group.name || "_"}>
            {group.name && (
              <button
                type="button"
                aria-expanded={!folded[group.name]}
                aria-label={`${group.name}, ${group.bots.length} ${group.bots.length === 1 ? "bot" : "bots"}`}
                onClick={() => setFolded((current) => ({ ...current, [group.name]: !current[group.name] }))}
                onContextMenu={(event) => {
                  event.preventDefault();
                  if (group.name !== "Unassigned") onSectionMenu(event, group.name);
                }}
                className="group flex h-6 w-full items-center gap-1 px-2.5 text-[11.5px] text-text-subtle hover:text-fg"
              >
                {group.name}
                <ChevronDown
                  size={11}
                  aria-hidden="true"
                  className={clsx(
                    "opacity-0 transition-[opacity,transform] group-hover:opacity-100",
                    folded[group.name] && "-rotate-90",
                  )}
                />
              </button>
            )}
            <Fold open={!folded[group.name]}>{group.bots.map(row)}</Fold>
          </div>
        ))}
        <NewBotRow />
      </Fold>
    </section>
  );
}
