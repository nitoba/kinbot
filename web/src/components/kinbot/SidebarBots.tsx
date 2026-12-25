// The expanded sidebar's BOTS list (Guide · Sidebar): one row per bot with its face (and status badge), its name and
// the live line from lib/kinbot/sidebar.ts, a count bubble, then "New bot". The section folds with an animation, and a row
// arrives once. Kinbot's roster rows, kept for the phone's full-screen list, stay in Sidebar.tsx.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { ChevronDownIcon, EllipsisIcon, PlusIcon } from "../../icons";
import { openDialog, select, toast, updateBot } from "../../store";
import { botRole } from "../../lib/botRoles";
import { botTokens } from "../../lib/kinbot/botTokens";
import { pausedLine } from "../../lib/kinbot/spend";
import { useBudgetPausedBot } from "../../lib/kinbot/spendHooks";
import { enterOnce } from "../../lib/kinbot/enter";
import { useSidebarGrowth } from "../../lib/kinbot/sidebarGrowth";
import {
  ROSTER_SPOKEN,
  rosterBubble,
  rosterLine,
  rosterState,
  type BotRoster,
  type RosterTone,
} from "../../lib/kinbot/sidebar";
import {
  UNASSIGNED,
  dragEnabled,
  dropTargets,
  edgeLine,
  groupOf,
  sectionShows,
  movedLine,
  sectionPatch,
  stepTarget,
} from "../../lib/kinbot/sectionDrag";
import type { Bot } from "../../lib/types";
import { HoldButton, type MenuPoint } from "../ui";
import { BotDragGhost } from "./BotDragGhost";
import { BotPeek } from "./BotPeek";
import { useWorkingPhrase } from "./ChatItems";
import { RosterFace } from "./RosterFace";
import { ShimmerText } from "./Shimmer";
import { scrollParent, useSectionDrag } from "./useSectionDrag";
import { useRosters } from "./useRosters";
import { t } from "../../lib/i18n";

/** The bot's tag ("Main Bot"), in the current language. */
export const roleName = (bot: Bot) => {
  const role = botRole(bot);
  return role && t(role === "Main Bot" ? "sidebar.role.main" : "sidebar.role.creator");
};

// Live work is in the bot's own colour (sidebar.css, .kin-bot-live), the way the guide draws it.
const TONE_CLASS: Record<RosterTone, string> = {
  working: "kin-bot-live",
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
  fresh,
}: {
  title: string;
  /** The section just joined the sidebar and has not been opened: a small "New" after its name (issue #294). */
  fresh?: boolean;
  count: number;
  open: boolean;
  onToggle: () => void;
  addLabel: string;
  onAdd: () => void;
}) {
  return (
    <div className="kin-section-title group flex h-[30px] items-center px-2.5">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={t("sidebar.items", { title, count })}
        className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-md text-left text-[11px] font-semibold tracking-[0.8px] text-text-subtle uppercase hover:text-fg"
      >
        {title}
        {fresh && (
          <span className="kin-bubble kin-nav-count kin-nav-new" data-tone="fresh">
            {t("sidebar.new")}
          </span>
        )}
        <ChevronDownIcon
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
        className="-mr-1 grid size-6 place-items-center rounded-md text-text-subtle hover:bg-hover hover:text-fg"
      >
        <PlusIcon size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** One bot. Its line says what the bot is doing (or what waits on you); a change cross-fades. */
export const SidebarBotRow = memo(function SidebarBotRow({
  bot,
  roster,
  selected,
  onMenu,
  section,
  dragProps,
  dragging = false,
  onKeyMove,
}: {
  bot: Bot;
  roster: BotRoster;
  selected: boolean;
  onMenu: (point: MenuPoint, bot: Bot) => void;
  /** (#89) The section the row is shown in (null while pinned); with `dragProps` the row can be dragged to another. */
  section?: string | null;
  dragProps?: ReturnType<typeof useSectionDrag>["rowProps"];
  /** This is the row being dragged: it stays where it was, quiet, while its ghost follows the pointer. */
  dragging?: boolean;
  /** Alt+ArrowDown / Alt+ArrowUp on the row: send the bot to the next or the previous section. */
  onKeyMove?: (bot: Bot, step: 1 | -1) => void;
}) {
  const watched = roster.only && !roster.only.open ? roster.only.id : "";
  const phrase = useWorkingPhrase(watched, !!watched);
  const state = rosterState(roster);
  // A bot its cap holds says so, whatever its chats are doing: "Asleep" would be a quiet lie.
  const line = pausedLine(useBudgetPausedBot(bot.slug)) ?? rosterLine(roster, phrase);
  const bubble = rosterBubble(roster);
  const role = roleName(bot);
  const movable = !!dragProps && !!onKeyMove;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onKeyMove || !event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    onKeyMove(bot, event.key === "ArrowDown" ? 1 : -1);
  };
  return (
    <div
      ref={enterOnce}
      className="kin-bot-row roster-row relative"
      data-status={state}
      data-tone={line.tone}
      data-bot-slug={bot.slug}
      data-unread-chat={bot.mainThreadId ?? undefined}
      data-dragging={dragging || undefined}
      {...(dragProps && section !== undefined ? dragProps(bot.slug, section) : {})}
      onKeyDown={movable ? onKeyDown : undefined}
    >
      <HoldButton
        aria-label={`${t("sidebar.chatWith", { name: bot.name })}${role ? `, ${role.toLowerCase()}` : ""}${ROSTER_SPOKEN[state]}`}
        aria-description={[
          line.text,
          bubble ? t(`sidebar.bubble.${bubble.tone}`, { count: bubble.count }) : "",
          movable ? t("sidebar.moveHint") : "",
        ]
          .filter(Boolean)
          .join(". ")}
        aria-keyshortcuts={movable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        aria-current={selected ? "page" : undefined}
        onClick={() => select(bot.slug)}
        onMenu={(point) => onMenu(point, bot)}
        className={clsx(
          "bot-row kin-bot-button flex h-[50px] w-full items-center gap-3 rounded-[14px] px-2.5 text-left",
          selected ? "kin-lit bg-active" : "hover:bg-hover",
        )}
        style={selected ? botTokens(bot.color) : undefined}
        data-selected={selected || undefined}
      >
        <RosterFace bot={bot} roster={roster} size={36} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="bot-row-name font-display truncate text-sm leading-[18px] font-semibold tracking-[-0.2px]! text-fg">
              {bot.name}
            </span>
            {role && (
              <span
                key={role}
                className="kin-swap kin-role-tag shrink-0 text-[10.5px] leading-4 text-muted"
                aria-hidden="true"
              >
                {role}
              </span>
            )}
          </span>
          <span
            key={`${line.tone}:${line.text}`}
            className={clsx(
              "kin-swap kin-bot-line block truncate text-[12px] leading-4 font-normal",
              TONE_CLASS[line.tone],
            )}
            style={line.tone === "working" ? botTokens(bot.color) : undefined}
          >
            {line.tone === "working" ? <ShimmerText className="kin-bot-live">{line.text}</ShimmerText> : line.text}
          </span>
        </span>
        {bubble && (
          <span
            key={`${bubble.tone}:${bubble.count}`}
            className="kin-count kin-bubble kin-bot-badge tabular"
            data-tone={bubble.tone}
            aria-hidden="true"
          >
            {bubble.count}
          </span>
        )}
      </HoldButton>
      <button
        type="button"
        data-no-drag
        aria-label={t("sidebar.optionsFor", { name: bot.name })}
        title={t("sidebar.optionsFor", { name: bot.name })}
        onClick={(event) => onMenu(event, bot)}
        className="kin-row-options absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-sidebar text-muted hover:bg-hover"
      >
        <EllipsisIcon size={15} aria-hidden="true" />
      </button>
    </div>
  );
});

/** The dashed "+" row at the end of the bots. */
export function NewBotRow() {
  return (
    <button
      type="button"
      onClick={() => openDialog("new-bot")}
      className="kin-add-bot flex h-11 w-full items-center gap-3 rounded-xl pr-2.5 pl-3 text-left hover:bg-hover"
    >
      <span className="kin-add-bot-mark grid size-8 shrink-0 place-items-center rounded-[11px] border border-dashed border-line text-text-subtle">
        <PlusIcon size={16} aria-hidden="true" />
      </span>
      <span className="text-[13.5px] font-medium text-muted">{t("sidebar.newBot")}</span>
    </button>
  );
}

/** The rail's "+": the dashed circle, no label. */
export function NewBotRail() {
  return (
    <button
      type="button"
      onClick={() => openDialog("new-bot")}
      title={t("sidebar.newBot")}
      aria-label={t("sidebar.newBot")}
      className="kin-add-bot kin-rail-add grid size-10 place-items-center rounded-[12px] hover:bg-hover"
    >
      <span className="kin-add-bot-mark grid size-9 place-items-center rounded-full border border-dashed border-line text-text-subtle">
        <PlusIcon size={16} aria-hidden="true" />
      </span>
    </button>
  );
}

type Group = { name: string; bots: Bot[] };

/**
 * The rail's bots: a 36 px face on a 40 px tile (45 px apart, the guide's pitch), in the same column as the expanded
 * rows' faces. The face is the BOTS row's (`RosterFace`), so the rail and the row never disagree; unread keeps a dot.
 */
export function RailBots({
  pinned,
  groups,
  selected,
  onMenu,
}: {
  pinned: Bot[];
  groups: Group[];
  selected: string | null;
  onMenu: (point: MenuPoint, bot: Bot) => void;
}) {
  const all = useMemo(() => [...pinned, ...groups.flatMap((group) => group.bots)], [pinned, groups]);
  const rosters = useRosters(all, selected);
  return [pinned, ...groups.map((group) => group.bots)]
    .filter((list) => list.length)
    .map((list, index) => (
      <div key={index} className="flex flex-col items-center gap-[5px] border-b border-line py-3 last:border-0">
        {list.map((bot) => {
          const roster = rosters[bot.slug];
          const state = rosterState(roster);
          const role = roleName(bot);
          return (
            <BotPeek key={bot.slug} bot={bot}>
              <HoldButton
                aria-label={bot.name}
                aria-description={`${role ?? ""}${ROSTER_SPOKEN[state]}`.replace(/^, /, "") || undefined}
                aria-current={selected === bot.slug ? "page" : undefined}
                onClick={() => select(bot.slug)}
                onMenu={(point) => onMenu(point, bot)}
                className={clsx(
                  "kin-rail-bot relative grid size-10 place-items-center rounded-[12px]",
                  selected === bot.slug ? "kin-lit bg-active" : "hover:bg-hover",
                )}
                style={selected === bot.slug ? botTokens(bot.color) : undefined}
              >
                <RosterFace bot={bot} roster={roster} size={36} />
                {state === "unread" && (
                  <span
                    className="kin-count absolute top-0 right-0 size-2 rounded-full bg-accent ring-2 ring-[var(--bg-sidebar)]"
                    aria-hidden="true"
                  />
                )}
              </HoldButton>
            </BotPeek>
          );
        })}
      </div>
    ));
}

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
  const all = useMemo(() => [...pinned, ...groups.flatMap((group) => group.bots)], [pinned, groups]);
  const rosters = useRosters(all, selected);
  const root = useRef<HTMLElement>(null);
  const showAll = useSidebarGrowth((state) => state.showAll);

  // (#89) Dragging a bot into another section, and the keyboard's way to the same (Alt+ArrowDown / Alt+ArrowUp on a
  // row). "Move to" in the bot's menu is the way that needs neither, and saves the same thing.
  const latest = useRef({ groups, all });
  useEffect(() => {
    latest.current = { groups, all };
  });
  const [announcement, setAnnouncement] = useState("");
  // The row the keys moved: once it is in its new section it gets the focus back (the row is made again there).
  const refocus = useRef<{ slug: string; target: string } | null>(null);
  const moveTo = useCallback(async (slug: string, target: string, byKey = false) => {
    const bot = latest.current.all.find((candidate) => candidate.slug === slug);
    if (!bot) return;
    // Asked for before the save, which publishes the new list first: the effect below finds the row where it ends up.
    if (byKey) refocus.current = { slug, target };
    try {
      await updateBot(slug, sectionPatch(target));
      setAnnouncement(movedLine(bot.name, target));
    } catch (error) {
      refocus.current = null;
      toast(error instanceof Error ? error.message : t("sidebar.moveFailed"));
    }
  }, []);
  const moveByKey = useCallback(
    (bot: Bot, step: 1 | -1) => {
      const { groups: current } = latest.current;
      const target = stepTarget(groupOf(current, bot.slug), dropTargets(current), step);
      if (target) void moveTo(bot.slug, target, true);
      else setAnnouncement(edgeLine(bot.name, step));
    },
    [moveTo],
  );
  const { drag, ghostRef, rowProps } = useSectionDrag({
    enabled: dragEnabled(groups),
    onDrop: (slug, target) => void moveTo(slug, target),
    scroller: () => scrollParent(root.current),
  });
  const targets = dropTargets(groups);
  const dragged = drag ? all.find((candidate) => candidate.slug === drag.slug) : undefined;
  useEffect(() => {
    const asked = refocus.current;
    if (!asked || groupOf(groups, asked.slug) !== asked.target) return;
    refocus.current = null;
    [...(root.current?.querySelectorAll<HTMLElement>("[data-bot-slug]") ?? [])]
      .find((row) => row.dataset.botSlug === asked.slug)
      ?.querySelector<HTMLElement>(".bot-row")
      ?.focus();
  }, [groups]);
  const row = (bot: Bot, section: string | null) => (
    <SidebarBotRow
      key={bot.slug}
      bot={bot}
      roster={rosters[bot.slug]}
      selected={selected === bot.slug}
      onMenu={onMenu}
      section={section}
      dragProps={targets.length ? rowProps : undefined}
      dragging={drag?.slug === bot.slug}
      onKeyMove={targets.length ? moveByKey : undefined}
    />
  );
  const zone = (name: string) => ({
    "data-drop-section": name,
    "data-drop": drag && drag.over === name && drag.from !== name ? "over" : undefined,
  });
  return (
    <section ref={root} aria-label={t("sidebar.bots")} className="kin-bots" data-dragging-bot={drag ? "" : undefined}>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <SectionHeader
        title={t("sidebar.bots")}
        count={all.length}
        open={open}
        onToggle={toggle}
        addLabel={t("sidebar.newBot")}
        onAdd={() => openDialog("new-bot")}
      />
      <Fold open={open}>
        {pinned.map((bot) => row(bot, null))}
        {groups
          // A section with no bot has no heading (#294), unless everything is shown or a bot is on its way to one.
          .filter((group) => !group.name || sectionShows(group, showAll, !!drag))
          .map((group) => (
            <div key={group.name || "_"} className="kin-drop-zone" {...(group.name ? zone(group.name) : {})}>
              {group.name && (
                <button
                  type="button"
                  aria-expanded={!folded[group.name]}
                  aria-label={t("sidebar.groupCount", { name: group.name, count: group.bots.length })}
                  onClick={() => setFolded((current) => ({ ...current, [group.name]: !current[group.name] }))}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    if (group.name !== "Unassigned") onSectionMenu(event, group.name);
                  }}
                  className="group flex h-6 w-full items-center gap-1 px-2.5 text-[11.5px] text-text-subtle hover:text-fg"
                >
                  {group.name}
                  <ChevronDownIcon
                    size={11}
                    aria-hidden="true"
                    className={clsx(
                      "opacity-0 transition-[opacity,transform] group-hover:opacity-100",
                      folded[group.name] && "-rotate-90",
                    )}
                  />
                </button>
              )}
              <Fold open={!folded[group.name]}>{group.bots.map((bot) => row(bot, group.name || UNASSIGNED))}</Fold>
            </div>
          ))}
        {drag && targets.length > 0 && !groups.some((group) => group.name === UNASSIGNED) && (
          // While a bot is dragged and nobody is unassigned yet, there is still a place to put it back.
          <div className="kin-drop-zone kin-drop-empty" {...zone(UNASSIGNED)}>
            {t("sidebar.dropUnassign")}
          </div>
        )}
        <NewBotRow />
      </Fold>
      {drag && dragged && (
        <BotDragGhost bot={dragged} over={!!drag.over && drag.over !== drag.from} ghostRef={ghostRef} />
      )}
    </section>
  );
}
