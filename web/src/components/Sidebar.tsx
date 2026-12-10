import { useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import clsx from "clsx";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowLeftRightIcon,
  ArrowUpIcon,
  BotIcon,
  CircleUserIcon,
  BriefcaseBusinessIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleAlertIcon,
  CloudDownloadIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  FolderInputIcon,
  FolderKanbanIcon,
  FolderPlusIcon,
  GaugeIcon,
  Grid2x2PlusIcon,
  LayoutGridIcon,
  ListChecksIcon,
  LogOutIcon,
  MailOpenIcon,
  MapIcon,
  PanelLeftCloseIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  SmartphoneIcon,
  StarIcon,
  TrashIcon,
  UsersIcon,
  WandSparklesIcon,
} from "../icons";
import { ProfileSwitcher } from "./ProfileSwitcher";
import { ActivityAvatar } from "./ActivityAvatar";
import { Menu, Modal, Pill, RoundButton, type MenuItem } from "./ui";
import { useUsagePeak } from "./UsagePanel";
import { UpdatePopover, useUpdateNotice } from "./RemoteAccess";
import {
  archivedInT3,
  unarchiveBotProject,
  ensureBotSection,
  isSettled,
  setThreadDone,
  botStatus,
  mainThread,
  markThreadRead,
  markThreadUnread,
  openDialog,
  openSettings,
  openProjects,
  botMainThreadKey,
  quietRoutinePass,
  select,
  setSidebarCompact,
  toast,
  updateBot,
  useApp,
  useProjectsOn,
  type BotStatus,
  openBotMap,
  openWork,
} from "../store"; // Section saves go through lib/kinbot/botMapActions
import { followBoard, isOpenTask, useBoard } from "../lib/projects";
import { copyText } from "../lib/t3";
import { useAccount } from "../lib/kinbot/account/accountStore";
import { signOutOrSay } from "../lib/kinbot/account/sessionActions";
import { RoomsSection } from "./Rooms";
import { botRole, comparePinnedBots, isPinnedBot } from "../lib/botRoles";
import {
  chatOnScreen,
  isThreadWorking,
  threadDot,
  threadNeedsRead,
  notificationStateSuffix,
  type ChatSurface,
} from "../lib/notificationDots";
import { availableSections } from "../lib/sections";
import { deleteSection as deleteSavedSection, moveSection } from "../lib/kinbot/botMapActions"; // Section changes read the saved order in the settings queue
import type { Bot, ThreadShell } from "../lib/types";
import { BotsSection, NewBotRail, RailBots } from "./kinbot/SidebarBots";
import { RailBrand } from "./kinbot/SidebarBrand";
import { RailScroll } from "./kinbot/RailScroll";
import { SidebarNav } from "./kinbot/SidebarNav";
import { SidebarBrand } from "./kinbot/SidebarBrand";
import { SidebarFooter } from "./kinbot/SidebarFooter";
import { InstallApp } from "./kinbot/InstallApp"; // "Install app"
import { Spinner } from "./kinbot/Shimmer";
import { useUpdateRun } from "../lib/kinbot/systemInfo";
import { WhatsNewIconButton } from "./kinbot/WhatsNewBadge"; // What's new's corner (#200)
import { PRODUCT_NAME } from "../../../shared/brand.mts";
import { RoomsRail, RoomsSection as RoomsList } from "./kinbot/SidebarRooms";
import { useHealthMenuItem, useNeedsCount } from "./kinbot/useNeedsYou";
import { NeedsYouRow } from "./kinbot/NeedsYouRow";
import { AllChatsRow } from "./kinbot/AllChatsRow";
import { RoutinesRow } from "./kinbot/RoutinesRow";
import { HomeRow } from "./kinbot/HomeRow";
import { setThreadArchived } from "../lib/kinbot/chatActions";
import { t } from "../lib/i18n";
import { RAIL_WIDTH, useSidebarMotion } from "../lib/kinbot/sidebarMotion"; // The rail animates its width
import { enterOnce } from "../lib/kinbot/enter"; // Rows fade up once, not on every reorder

function preview(bot: Bot, status: BotStatus) {
  const s = useApp.getState();
  const latest = bot.mainThreadId ? s.previews[bot.mainThreadId] : undefined;
  if (status === "done")
    return {
      text: latest?.text ?? t("sidebarMain.finished"),
      tone: "muted" as const,
      icon: <CheckIcon size={15} />,
      at: latest?.at,
    };
  if (status === "waiting")
    return {
      text: `${t("sidebar.waitingSaid")}${latest ? `: ${latest.text}` : ""}`,
      tone: "attention" as const,
      icon: null,
      at: latest?.at,
    };
  if (!latest) return { text: bot.label || t("words.newBot"), tone: "muted" as const, icon: null, at: null };
  const icon =
    latest.kind === "attachment" ? (
      <PaperclipIcon size={15} />
    ) : latest.kind === "sent" ? (
      <SendIcon size={15} />
    ) : latest.kind === "question" ? (
      <ListChecksIcon size={15} />
    ) : null;
  return { text: latest.text, tone: "muted" as const, icon, at: latest.at };
}

const lastActivity = (bot: Bot, s = useApp.getState()) => {
  const thread = mainThread(bot, s);
  return (bot.mainThreadId ? s.previews[bot.mainThreadId]?.at : null) ?? thread?.updatedAt ?? bot.createdAt ?? "";
};

export function Sidebar({ wide = false }: { wide?: boolean }) {
  const bots = useApp((s) => s.bots);
  const projects = useApp((s) => s.projects);
  const threads = useApp((s) => s.threads);
  const previews = useApp((s) => s.previews);
  // a routine's quiet pass clears the unread marker once the notifier records it (the rosters read quietRuns too).
  useApp((s) => s.quietRuns);
  const selected = useApp((s) =>
    s.page === "work" ||
    s.page === "needs" ||
    s.page === "health" ||
    s.page === "chats" ||
    s.page === "home" ||
    s.page === "routines" ||
    s.page === "settings"
      ? null
      : s.selected,
  ); // Needs, chats, home, routines, settings
  const settings = useApp((s) => s.settings);
  const compact = useApp((s) => s.sidebarCompact);
  const restoreToggleFocus = useRef(false);
  const sidebarToggleRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    if (restoreToggleFocus.current) {
      restoreToggleFocus.current = false;
      button.focus();
    }
    return () => {
      restoreToggleFocus.current = button === document.activeElement;
    };
  }, []);
  const width = useApp((s) => s.sidebarWidth);
  const motion = useSidebarMotion(compact, !wide, width);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [deletingSection, setDeletingSection] = useState<string | null>(null);
  const [sectionBusy, setSectionBusy] = useState(false);
  const page = useApp((s) => s.page);
  const selectedThreadId = useApp((s) => s.selectedThreadId);
  const dialog = useApp((s) => s.dialog);
  const detailsOpen = useApp((s) => s.detailsOpen);
  const exchangeBotSlug = useApp((s) => s.exchangeBotSlug);
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    const update = () => setDocumentVisible(document.visibilityState === "visible");
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);
  const surface: ChatSurface = { selected, selectedThreadId, exchangeBotSlug, dialog, detailsOpen, page };
  const dotFor = (bot: Bot) => {
    const key = botMainThreadKey(bot),
      thread = mainThread(bot);
    return key
      ? threadDot(thread, {
          viewed: chatOnScreen(surface, bot, key, { visible: documentVisible, narrow: wide }),
          quiet: !!thread && quietRoutinePass(thread),
        })
      : null;
  };
  const projectsOn = useProjectsOn();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [showHidden, setShowHidden] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const list = useRef<HTMLDivElement>(null);
  const [attention, setAttention] = useState<"above" | "below" | null>(null);

  const { pinned, groups, hidden } = useMemo(() => {
    const all = Object.values(bots).sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
    const off = (b: Bot) => b.hidden || archivedInT3(b, projects);
    const visible = all.filter((b) => !off(b));
    const pinned = visible.filter(isPinnedBot).sort(comparePinnedBots);
    const rest = visible.filter((bot) => !isPinnedBot(bot));
    const order = [...(settings?.sections ?? [])];
    for (const b of rest) if (b.section && !order.includes(b.section)) order.push(b.section);
    const groups = order.map((name) => ({ name, bots: rest.filter((b) => b.section === name) }));
    const unassigned = rest.filter((b) => !b.section || !order.includes(b.section));
    if (unassigned.length) groups.push({ name: groups.length ? t("words.unassigned") : "", bots: unassigned });
    return { pinned, groups, hidden: all.filter(off) };
    // threads and previews affect ordering
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bots, threads, previews, settings?.sections, projects]);

  // The native roster offers a way back to a waiting chat that has scrolled out of view.
  const measureAttention = () => {
    const scroller = list.current;
    if (!wide || !scroller) return setAttention(null);
    const view = scroller.getBoundingClientRect();
    const rows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-status="waiting"]')).map((row) =>
      row.getBoundingClientRect(),
    );
    if (rows.some((row) => row.bottom > view.top + 76 && row.top < view.bottom)) return setAttention(null);
    setAttention(rows.some((row) => row.top <= view.top + 76) ? "above" : rows.length ? "below" : null);
  };
  useEffect(measureAttention);
  const jumpToAttention = () => {
    const scroller = list.current;
    const rows = Array.from(scroller?.querySelectorAll<HTMLElement>('[data-status="waiting"]') ?? []);
    (attention === "above" ? rows.at(-1) : rows[0])?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const openSectionMenu = (event: MenuPoint, name: string) => {
    event.preventDefault();
    const sections = groups.map((group) => group.name).filter((section) => section && section !== "Unassigned");
    const index = sections.indexOf(name);
    const move = (offset: number) => {
      void moveSection(sections, name, offset === -1 ? -1 : 1).catch((error) => toast(error.message)); // Worked out from the saved order inside the settings queue, so a queued Bot map change isn't undone
    };
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        // The audit did not establish the Android Rename form or desktop save behavior.
        { label: t("words.rename"), icon: <PencilIcon size={14} />, disabled: true },
        {
          label: wide ? t("sidebarMain.moveUpWide") : t("words.moveUp"),
          icon: <ArrowUpIcon size={14} />,
          disabled: index <= 0,
          onSelect: () => move(-1),
        },
        {
          label: wide ? t("sidebarMain.moveDownWide") : t("words.moveDown"),
          icon: <ArrowDownIcon size={14} />,
          disabled: index < 0 || index === sections.length - 1,
          onSelect: () => move(1),
        },
        {
          label: t("words.delete"),
          icon: <TrashIcon size={14} />,
          danger: true,
          onSelect: () => setDeletingSection(name),
        },
      ],
    });
  };
  const deleteSection = async () => {
    if (!deletingSection || sectionBusy) return;
    setSectionBusy(true);
    try {
      // A section is organization only. Deleting it never deletes its Bots.
      await deleteSavedSection(
        deletingSection,
        Object.values(bots).filter((bot) => bot.section === deletingSection),
      ); // The saved order is read inside the settings queue
      setDeletingSection(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.updateBotFailed"));
    } finally {
      setSectionBusy(false);
    }
  };

  /** One button for both: the choice between a Bot and a Room happens here, not in two pluses. */
  const openCreate = (event: { currentTarget: HTMLButtonElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      x: rect.left,
      y: rect.bottom + 6,
      items: [
        {
          label: t("words.newBot"),
          icon: <BotIcon size={14} />,
          detail: t("sidebarMain.answersOwn"),
          onSelect: () => openDialog("new-bot"),
        },
        {
          label: t("sidebarMain.newRoom"),
          icon: <UsersIcon size={14} />,
          detail: t("sidebarMain.botsTogether"),
          onSelect: () => openDialog({ kind: "room" }),
        },
      ],
    });
  };

  const openMenu = (e: MenuPoint, bot: Bot) => {
    e.preventDefault();
    const sections = availableSections(settings?.sections, bots, useApp.getState().rooms);
    const thread = mainThread(bot);
    const report = (operation: Promise<unknown>) =>
      operation.catch((error: unknown) => toast(error instanceof Error ? error.message : t("words.updateBotFailed")));
    const pinItem: MenuItem = {
      label: bot.pinned ? t("words.unpin") : t("words.pin"),
      icon: bot.pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
      onSelect: () => report(updateBot(bot.slug, { pinned: !bot.pinned })),
    };
    const moveItem: MenuItem = {
      label: t("sidebarMain.moveTo"),
      icon: <FolderIcon size={14} />,
      items: [
        ...sections.map((s) => ({
          label: s,
          icon: bot.section === s ? <CheckIcon size={14} /> : <FolderInputIcon size={14} />,
          onSelect: () => report(updateBot(bot.slug, { section: s, pinned: false })),
        })),
        ...(bot.section
          ? [
              {
                label: t("words.unassigned"),
                icon: <FolderInputIcon size={14} />,
                onSelect: () => report(updateBot(bot.slug, { section: null })),
              },
            ]
          : []),
        {
          label: t("sidebarMain.newSection"),
          icon: <FolderPlusIcon size={14} />,
          onSelect: () => {
            const name = prompt(t("sidebarMain.sectionName"))?.trim();
            if (!name) return;
            report(
              (async () => {
                const section = await ensureBotSection(name);
                await updateBot(bot.slug, { section, pinned: false });
              })(),
            );
          },
        },
      ],
    };
    const mainBotItem: MenuItem = bot.primary
      ? {
          label: wide ? t("sidebarMain.replacePrimary") : t("sidebarMain.replaceWith"),
          icon: <ArrowLeftRightIcon size={14} />,
          onSelect: () => openDialog({ kind: "main-bot", intent: { kind: "replace" } }),
        }
      : {
          label: t("sidebarMain.replaceWith"),
          icon: <StarIcon size={14} />,
          onSelect: () => openDialog({ kind: "main-bot", intent: { kind: "replace" }, initialSlug: bot.slug }),
        };
    // The same read state as the dot, so a working Bot with an unread reply offers Mark as Read.
    const shell = mainThread(bot);
    const unread = !!shell && !quietRoutinePass(shell) && threadNeedsRead(shell);
    const mainKey = botMainThreadKey(bot);
    const unreadItem: MenuItem = {
      label: unread
        ? wide
          ? t("sidebarMain.markReadWide")
          : t("sidebarMain.markReadTitle")
        : t("sidebarMain.markUnreadTitle"),
      icon: unread && wide ? <CircleCheckIcon size={14} /> : <MailOpenIcon size={14} />,
      onSelect: () => mainKey && report(unread ? markThreadRead(mainKey) : markThreadUnread(mainKey)),
    };
    const renameItem: MenuItem = {
      label: t("sidebarMain.renameBot"),
      icon: <PencilIcon size={14} />,
      onSelect: () => openDialog({ kind: "rename-bot", slug: bot.slug }),
    };
    const copyIdItem: MenuItem = {
      label: t("sidebarMain.copyId"),
      icon: <CopyIcon size={14} />,
      onSelect: () => {
        if (!bot.mainThreadId) {
          toast(t("sidebarMain.idUnavailable"));
          return;
        }
        copyText(bot.mainThreadId).then(
          () => toast(t("sidebarMain.idCopied")),
          () => toast(t("sidebarMain.idFailed")),
        );
      },
    };
    const t3Archived = archivedInT3(bot, projects);
    const creatorItem: MenuItem = {
      label: bot.creator ? t("sidebarMain.removeCreator") : t("sidebarMain.makeCreator"),
      icon: <WandSparklesIcon size={14} />,
      disabled: bot.primary || bot.hidden || t3Archived,
      onSelect: () => report(updateBot(bot.slug, { creator: !bot.creator })),
    };
    const hideItem: MenuItem =
      bot.hidden || t3Archived
        ? {
            label: wide ? t("sidebarMain.unhide") : t("sidebarMain.showSidebar"),
            icon: <EyeIcon size={14} />,
            onSelect: () =>
              report(
                (async () => {
                  if (t3Archived) await unarchiveBotProject(bot);
                  if (bot.hidden) await updateBot(bot.slug, { hidden: false });
                })(),
              ),
          }
        : {
            label: wide ? t("words.hide") : t("sidebarMain.hideSidebar"),
            danger: wide,
            icon: <EyeOffIcon size={14} />,
            onSelect: () =>
              bot.primary
                ? openDialog({ kind: "main-bot", intent: { kind: "hide", slug: bot.slug } })
                : report(updateBot(bot.slug, { hidden: true, pinned: false })),
          };
    const deleteItem: MenuItem = {
      label: bot.adopted ? t("sidebarMain.plainProject") : t("words.delete"),
      icon: bot.adopted ? <FolderInputIcon size={14} /> : <TrashIcon size={14} />,
      danger: true,
      onSelect: () =>
        bot.primary && Object.keys(bots).length > 1
          ? openDialog({ kind: "main-bot", intent: { kind: "delete", slug: bot.slug } })
          : openDialog({ kind: "delete-bot", slug: bot.slug }),
    };
    if (wide) {
      const pinned = isPinnedBot(bot);
      const items: MenuItem[] = [
        ...(!pinned ? lifecycleItems(thread) : []),
        unreadItem,
        ...(bot.primary ? [mainBotItem] : [pinItem, moveItem]),
        hideItem,
        {
          label: t("words.more"),
          icon: <EllipsisIcon size={14} />,
          items: [
            ...(pinned ? lifecycleItems(thread) : []),
            ...(bot.primary ? [] : [mainBotItem, creatorItem]),
            renameItem,
            copyIdItem,
            deleteItem,
          ],
        },
      ];
      setMenu({ x: e.clientX, y: e.clientY, items });
      return;
    }
    const [finishItem, ...archiveItems] = lifecycleItems(thread);
    const items: MenuItem[] = [
      ...(finishItem ? [finishItem] : []),
      unreadItem,
      ...(bot.primary ? [] : [pinItem, moveItem]),
      renameItem,
      {
        label: t("words.more"),
        icon: <EllipsisIcon size={14} />,
        items: [...archiveItems, mainBotItem, creatorItem, copyIdItem, hideItem],
      },
      "divider",
      deleteItem,
    ];
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  if (!wide && compact)
    return (
      <aside
        className={clsx("compact-sidebar flex h-full shrink-0 flex-col bg-sidebar", motion.className)}
        style={{ ...motion.style, width: RAIL_WIDTH }}
        onAnimationEnd={motion.onAnimationEnd}
        aria-label={t("words.bots")}
        aria-description={t("sidebarMain.toggleCompact")}
        aria-keyshortcuts="Meta+B"
      >
        <RailBrand onExpand={() => setSidebarCompact(false)} buttonRef={sidebarToggleRef} />
        {/* The ball is the Expand button */}
        <RailScroll>
          {/* 72 px rail, 36-40 px tiles, scrolls with edge fades */}
          <div className="flex justify-center">
            <ProfileSwitcher />
          </div>
          <SidebarNav compact />
          {/* Home to Bot map, as icons */}
          <div className="mx-auto mt-3 h-px w-9 bg-line" aria-hidden="true" />
          <RailBots pinned={pinned} groups={groups} selected={selected} onMenu={openMenu} />
          {/* The BOTS rows' faces, 45 px apart, with the hover card */}
          <div className="flex justify-center pt-1 pb-3">
            <NewBotRail />
          </div>
          <RoomsRail />
          {/* "#" with the members' faces */}
        </RailScroll>
        <div className="flex shrink-0 flex-col items-center gap-2 pt-2 empty:hidden">
          <InstallApp variant="rail" />
          <WhatsNewIconButton rail />
          <UpdateButton />
        </div>
        {/* Install app above the update button */}
        <AccountRow compact />
        {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      </aside>
    );

  return (
    <aside
      aria-description={t("sidebarMain.toggleCompact")}
      aria-keyshortcuts="Meta+B"
      className={clsx(
        "bot-sidebar flex h-full shrink-0 flex-col bg-sidebar",
        wide ? "mobile-home w-full" : "py-1.5",
        motion.className,
      )}
      style={wide ? undefined : { ...motion.style, width }}
      onAnimationEnd={motion.onAnimationEnd}
    >
      {/* Width animation */}
      {wide ? (
        <div className="sidebar-header flex h-[52px] shrink-0 items-center justify-end gap-2 px-3">
          <ProfileSwitcher />
          <RoundButton
            onClick={() => openDialog("search")}
            title={t("sidebarMain.searchShortcut")}
            aria-label={t("words.search")}
          >
            <SearchIcon size={19} />
          </RoundButton>
          <button
            className="mobile-account grid size-11 place-items-center rounded-full border border-line bg-elevated text-[18px] font-semibold"
            aria-label={t("words.settings")}
            onClick={() => {
              useApp.setState({ settingsPane: "overview" });
              openDialog("settings");
            }}
          >
            {(settings?.userName || t("words.you"))[0].toUpperCase()}
          </button>
        </div>
      ) : (
        <SidebarBrand profile={<ProfileSwitcher />}>
          {/* The brand row; the + of each section replaces Create */}
          <RoundButton
            className="rounded-[8px]! border-0 bg-transparent"
            onClick={() => openDialog("search")}
            title={t("sidebarMain.searchShortcut")}
            aria-label={t("words.search")}
          >
            <SearchIcon size={16} />
          </RoundButton>
          <RoundButton
            ref={sidebarToggleRef}
            className="rounded-[8px]! border-0 bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            onClick={() => setSidebarCompact(true)}
            title={t("sidebarMain.collapseShortcut")}
            aria-label={t("sidebarMain.collapse")}
            aria-keyshortcuts="Meta+B"
          >
            <PanelLeftCloseIcon size={16} />
          </RoundButton>
        </SidebarBrand>
      )}

      {wide && attention && (
        <button
          className="mobile-attention pop-in"
          aria-label={t("sidebarMain.jumpAttention", { count: attention })}
          onClick={jumpToAttention}
        >
          {t("sidebarMain.needsAttention")}
          {attention === "above" ? (
            <ChevronUpIcon size={18} aria-hidden="true" />
          ) : (
            <ChevronDownIcon size={18} aria-hidden="true" />
          )}
        </button>
      )}

      <div
        ref={list}
        onScroll={wide ? measureAttention : undefined}
        className="bot-list scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3"
      >
        {wide ? (
          <div className={clsx("mb-1 grid gap-1", projectsOn && "grid-cols-2")}>
            <HomeRow large={wide} current={page === "home"} />
            {projectsOn && <ProjectsRow large={wide} current={page === "projects"} short />}
            <MapRow large={wide} current={page === "map"} />
            <NeedsYouRow large={wide} current={page === "needs"} />
            <AllChatsRow large={wide} current={page === "chats"} />
            <RoutinesRow large={wide} current={page === "routines"} />
            <WorkRow large={wide} current={page === "work"} />
          </div>
        ) : (
          <SidebarNav extra={projectsOn && <ProjectsRow large={false} current={page === "projects"} short />} />
        )}
        {/* The guide's order, with counts */}
        {wide &&
          pinned.length > 0 && ( // On a desktop the pinned bots are rows of BOTS
            <div className="pinned-bots flex flex-wrap gap-1 px-1 pt-1 pb-3">
              {pinned.map((b) => {
                const st = botStatus(b);
                const role = botRole(b);
                const dot = dotFor(b);
                const working = isThreadWorking(mainThread(b));
                return (
                  <div key={b.slug} className="relative" data-status={st}>
                    <RosterButton
                      onClick={() => select(b.slug)}
                      onMenu={(e) => openMenu(e, b)}
                      aria-label={`${b.name}${role ? ", " + role.toLowerCase() : ""}${notificationStateSuffix(dot, working)}`}
                      data-dot={dot?.state}
                      data-working={working || undefined}
                      className={clsx(
                        "pinned-bot flex w-[76px] flex-col items-center gap-1.5 rounded-2xl pt-2.5 pb-2 transition-colors",
                        selected === b.slug ? "bg-active" : "hover:bg-hover",
                      )}
                    >
                      <span className="relative">
                        <ActivityAvatar
                          threadId={b.mainThreadId}
                          status={st}
                          quietWaiting={wide}
                          shape={b.shape}
                          color={b.color}
                          material={b.material}
                          picture={b.avatarImage}
                          size={wide ? 52 : 60}
                          role={role}
                          badge
                          badgeSurface="sidebar"
                        />
                      </span>
                      <span className="pinned-name w-full truncate px-1 text-center text-[12px] text-fg/90">
                        {b.name}
                        {role && (
                          <span className="pinned-role-label block text-[10px] text-muted">
                            {t(role === "Main Bot" ? "sidebar.role.main" : "sidebar.role.creator")}
                          </span>
                        )}
                      </span>
                    </RosterButton>
                    <button
                      aria-label={t("words.optionsFor", { name: b.name })}
                      title={t("words.optionsFor", { name: b.name })}
                      onClick={(event) => openMenu(event, b)}
                      className="absolute -top-1 right-0 grid size-7 place-items-center rounded-full bg-sidebar text-muted hover:bg-hover"
                    >
                      <EllipsisIcon size={16} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

        {!wide && (
          <BotsSection
            pinned={pinned}
            groups={groups}
            selected={selected}
            onMenu={openMenu}
            onSectionMenu={(point, name) => openSectionMenu(point, name)}
          />
        )}
        {/* The BOTS list */}
        {wide &&
          groups.map((g) => (
            // On a desktop the sections are BOTS' (above); the phone's list keeps these
            <div key={g.name || "_"} className="mb-2">
              {g.name && (
                <RosterButton
                  onMenu={(event) => {
                    if (g.name !== "Unassigned") openSectionMenu(event, g.name);
                  }}
                  onClick={() => setCollapsed((c) => ({ ...c, [g.name]: !c[g.name] }))}
                  aria-expanded={!collapsed[g.name]}
                  aria-label={t("sidebarMain.section", { name: g.name, count: g.bots.length })}
                  className="bot-section-title group flex h-7 w-full items-center gap-1 px-2.5 text-[12.5px] text-muted hover:text-fg"
                >
                  {g.name}
                  {collapsed[g.name] && <span className="section-count">{g.bots.length}</span>}
                  <ChevronDownIcon
                    size={12}
                    className={clsx(
                      "section-chevron opacity-0 transition group-hover:opacity-100",
                      collapsed[g.name] && "-rotate-90",
                    )}
                  />
                </RosterButton>
              )}
              {!collapsed[g.name] && !g.bots.length && (
                <p className="section-empty px-2.5 py-2 text-[13px] text-muted">{t("words.noChatsShort")}</p>
              )}
              {!collapsed[g.name] &&
                g.bots.map((b) => (
                  <div key={b.slug}>
                    <BotRow
                      large={wide}
                      visible={documentVisible}
                      bot={b}
                      selected={selected === b.slug}
                      onMenu={openMenu}
                    />
                  </div>
                ))}
            </div>
          ))}

        {wide ? <RoomsSection large /> : <RoomsList />}
        {/* ROOMS */}

        {Object.keys(bots).length === 0 && (
          <div className="px-3 pt-6 text-center text-[13px] text-muted">
            {t("sidebarMain.noBots")}
            <button
              onClick={() => openDialog("new-bot")}
              className="mt-3 block w-full rounded-xl bg-hover py-2 text-fg hover:bg-active"
            >
              {t("sidebarMain.createFirst")}
            </button>
          </div>
        )}

        {hidden.length > 0 && (
          <div className="mt-1">
            <button
              onClick={() => setShowHidden((v) => !v)}
              className="flex h-7 w-full items-center gap-1 px-2.5 text-[12.5px] text-muted hover:text-fg"
            >
              {t("sidebarMain.hiddenBots", { count: hidden.length })}
              <ChevronRightIcon size={12} className={clsx("transition", showHidden && "rotate-90")} />
            </button>
            {showHidden &&
              hidden.map((b) => (
                <BotRow
                  key={b.slug}
                  large={wide}
                  visible={documentVisible}
                  bot={b}
                  selected={selected === b.slug}
                  onMenu={openMenu}
                />
              ))}
          </div>
        )}
      </div>

      {wide ? (
        <div className="mobile-home-toolbar flex shrink-0 items-center gap-3 px-4 py-3">
          <RoundButton
            className="size-11"
            onClick={() => openDialog("connect-apps")}
            aria-label={t("sidebar.connectApps")}
          >
            <Grid2x2PlusIcon size={21} />
          </RoundButton>
          <span className="me-auto flex items-center gap-3">
            <WhatsNewIconButton large />
            <UpdateButton large />
          </span>
          <button className="mobile-new-bot" onClick={openCreate} aria-label={t("sidebar.create")}>
            <PlusIcon size={20} aria-hidden="true" /> {t("sidebar.new")}
          </button>
        </div>
      ) : (
        <SidebarFooter update={<UpdateButton pill />} />
      )}
      {menu && <Menu {...menu} onClose={() => setMenu(null)} />}
      {deletingSection && (
        <Modal
          onClose={() => {
            if (!sectionBusy) setDeletingSection(null);
          }}
          className="section-delete w-[340px]"
        >
          <div className="p-5 text-[18px]">{t("sidebarMain.deleteSection", { name: deletingSection })}</div>
          <div className="flex justify-end gap-3 p-4">
            <Pill variant="ghost" disabled={sectionBusy} onClick={() => setDeletingSection(null)}>
              {t("words.cancel")}
            </Pill>
            <Pill variant="danger" disabled={sectionBusy} onClick={() => void deleteSection()}>
              {t("words.delete")}
            </Pill>
          </div>
        </Modal>
      )}
    </aside>
  );
}

/** The way to the Projects page, with the count of open to-dos once the board has loaded. */
function ProjectsRow({ large, current, short = false }: { large: boolean; current: boolean; short?: boolean }) {
  // Following the board here keeps the count live while the app is open.
  useEffect(() => followBoard(), []);
  const open = useBoard((s) => (s.status === "ready" ? Object.values(s.items).filter(isOpenTask).length : null));
  return (
    <button
      onClick={() => openProjects()}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "projects-nav flex w-full min-w-0 items-center gap-3 rounded-[10px] px-2 text-left transition-colors",
        large ? "py-[9px]" : "py-[7px]",
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] border border-line text-muted",
          large ? "size-11" : "size-9",
        )}
      >
        <FolderKanbanIcon size={large ? 20 : 17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] leading-5">{t("words.projects")}</span>
        <span className="block truncate text-[12.5px] leading-[18px] text-muted">
          {open === null
            ? short
              ? t("sidebarMain.todosShort")
              : t("sidebarMain.todosLong")
            : open
              ? t(short ? "sidebarMain.todosCount" : "sidebarMain.todosOpen", { count: open })
              : t("sidebarMain.nothingOpen")}
        </span>
      </span>
    </button>
  );
}

function WorkRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useNeedsCount(); // The Needs you page's own count, failures and budget pauses included
  return (
    <button
      type="button"
      onClick={openWork}
      aria-label={t("sidebar.work")}
      aria-description={count ? t("sidebar.waitingForYou", { count }) : undefined}
      title={compact ? t("sidebar.work") : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "relative flex min-w-0 items-center rounded-[10px] text-left transition-colors",
        compact ? "mt-2 size-[54px] justify-center" : "col-span-full w-full gap-3 px-2",
        !compact && (large ? "py-[9px]" : "py-[7px]"),
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] text-muted",
          !compact && "border border-line",
          large ? "size-11" : "size-9",
        )}
      >
        <BriefcaseBusinessIcon size={large ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && <span className="min-w-0 flex-1 text-[13.5px]">{t("sidebar.work")}</span>}
      {count > 0 && (
        <span
          key={count}
          className={clsx(
            "kin-count min-w-5 rounded-full bg-attention px-1 py-0.5 text-center text-[11px] font-semibold leading-4 text-app",
            compact && "absolute top-0 right-0",
          )}
          aria-hidden="true"
        >
          {count}
        </span>
      )}
      {/* Key + kin-count pop when the number changes */}
    </button>
  );
}

function MapRow({ large, current }: { large: boolean; current: boolean }) {
  const count = useApp((s) => Object.values(s.bots).filter((bot) => !bot.hidden).length);
  return (
    <button
      type="button"
      onClick={openBotMap}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "projects-nav flex w-full min-w-0 items-center gap-3 rounded-[10px] px-2 text-left transition-colors",
        large ? "py-[9px]" : "py-[7px]",
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] border border-line text-muted",
          large ? "size-11" : "size-9",
        )}
      >
        <MapIcon size={large ? 20 : 17} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] leading-5">{t("sidebar.map")}</span>
        <span className="block truncate text-[12.5px] leading-[18px] text-muted">
          {t("sidebar.botCount", { count })}
        </span>
      </span>
    </button>
  );
}

function BotRow({
  bot,
  selected,
  onMenu,
  large,
  visible,
}: {
  large: boolean;
  visible: boolean;
  bot: Bot;
  selected: boolean;
  onMenu: (e: MenuPoint, b: Bot) => void;
}) {
  useApp((s) => s.threads[bot.mainThreadId ?? ""]);
  const st = botStatus(bot);
  const marked = st === "unread"; // Working and waiting are the face's badge; only unread keeps its marker beside the text
  useApp((s) => s.previews[bot.mainThreadId ?? ""]);
  const p = preview(bot, st);
  const thread = useApp((s) => mainThread(bot, s));
  const key = botMainThreadKey(bot);
  const viewed = useApp((s) => (key ? chatOnScreen(s, bot, key, { visible, narrow: large }) : false));
  const quiet = useApp((s) => !!thread && quietRoutinePass(thread, s));
  const dot = threadDot(thread, { viewed, quiet });
  const working = isThreadWorking(thread);
  return (
    <div ref={enterOnce} className="roster-row relative" data-status={st}>
      {/* Arrives once */}
      <RosterButton
        aria-label={t("sidebarMain.chatWith", { name: bot.name, state: notificationStateSuffix(dot, working) })}
        onClick={() => select(bot.slug)}
        onMenu={(e) => onMenu(e, bot)}
        className={clsx(
          "bot-row flex w-full items-center gap-3 rounded-[10px] px-2 py-[9px] text-left transition-colors",
          selected ? "bg-active" : "hover:bg-hover",
        )}
      >
        <ActivityAvatar
          threadId={bot.mainThreadId}
          status={st}
          quietWaiting={large}
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={large ? 44 : 36}
          badge
          badgeSurface="sidebar"
        />
        {/* Status badge */}
        <span className={clsx("min-w-0 flex-1", !marked && "pr-7")}>
          <span className="flex items-baseline gap-2">
            <span className="bot-row-name block min-w-0 flex-1 truncate text-[13.5px] leading-5 text-fg">
              {bot.name}
            </span>
            <span className="bot-row-time hidden shrink-0 text-[12px] text-faint">
              {messageDate(p.at ?? undefined)}
            </span>
          </span>
          <span
            className={clsx(
              "bot-row-preview flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[18px]",
              p.tone === "attention" ? "text-attention" : "text-muted",
            )}
          >
            {p.icon && <PreviewIcon>{p.icon}</PreviewIcon>}
            <span className="min-w-0 truncate">{p.text}</span>
          </span>
        </span>
        {marked && <span className="row-status size-2 shrink-0 rounded-full bg-accent" />}
        {/* Unread only */}
      </RosterButton>
      <button
        aria-label={t("words.optionsFor", { name: bot.name })}
        title={t("words.optionsFor", { name: bot.name })}
        onClick={(event) => onMenu(event, bot)}
        className="row-options absolute top-1/2 right-1 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-hover"
      >
        <EllipsisIcon size={16} />
      </button>
    </div>
  );
}

function PreviewIcon({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 opacity-70" aria-hidden="true">
      {children}
    </span>
  );
}

export function messageDate(iso?: string, now = new Date()) {
  if (!iso) return "";
  const date = new Date(iso);
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return t("words.yesterday");
  if (now.getTime() - date.getTime() < 6 * 86_400_000) return date.toLocaleDateString([], { weekday: "long" });
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function AccountRow({ compact = false }: { compact?: boolean }) {
  const settings = useApp((s) => s.settings);
  const connection = useApp((s) => s.connection);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const name = settings?.userName || t("words.you");
  return (
    <div className={clsx("flex h-[60px] shrink-0 items-center gap-2 px-3", compact && "justify-center")}>
      <button
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setMenu({ x: r.left, y: r.top - 150 });
        }}
        aria-label={t("sidebarMain.accountMenu")}
        className={clsx(
          "flex min-w-0 items-center gap-2.5 rounded-xl px-1.5 py-1.5 hover:bg-hover",
          !compact && "flex-1",
        )}
      >
        <span className="relative grid size-7 place-items-center rounded-full bg-pill-soft text-[12px] font-medium">
          {name[0]?.toUpperCase()}
          <span
            className={clsx(
              "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-[var(--bg-sidebar)]",
              connection === "open" ? "bg-success" : connection === "connecting" ? "bg-attention" : "bg-danger",
            )}
            title={`T3 ${connection}`}
          />
        </span>
        {!compact && <span className="truncate text-[13.5px]">{name}</span>}
      </button>
      {!compact && (
        <RoundButton
          onClick={() => openDialog("connect-apps")}
          title={t("words.connectApps")}
          aria-label={t("words.connectApps")}
        >
          <LayoutGridIcon size={15} />
        </RoundButton>
      )}
      {!compact && <UpdateButton />}
      {menu && <AccountMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/**
 * T3 Code's footer update button: shown once Settings → Updates could install a newer release. It opens
 * a popover with what's new in it and an Update button.
 */
export function UpdateButton({
  large = false,
  pill = false,
  className,
}: {
  large?: boolean;
  /** The expanded sidebar's corner: "Restart for 0.2.3", the only thing the corner shows while an update waits (#200). */
  pill?: boolean;
  className?: string;
}) {
  const update = useUpdateNotice();
  const run = useUpdateRun(); // Says it here too: the popover may be closed
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!update?.installable) return null;
  const label = run.version
    ? t("whatsNew.updating", { version: run.version })
    : run.error
      ? t("whatsNew.updateFailed")
      : t("whatsNew.restart", { version: update.version });
  const Icon = run.error && !run.version ? CircleAlertIcon : CloudDownloadIcon;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          const el = e.currentTarget;
          setAnchor((open) => (open ? null : el));
        }}
        title={t("whatsNew.restartLabel", { product: PRODUCT_NAME, version: update.version })}
        aria-label={pill ? undefined : label}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-busy={run.version ? true : undefined}
        data-failed={run.error && !run.version ? "" : undefined}
        className={
          pill
            ? clsx("wn-restart", className)
            : clsx(
                "update-button grid shrink-0 place-items-center rounded-full bg-accent text-app transition-[filter] hover:brightness-110",
                large ? "size-11" : "size-[30px]",
                className,
              )
        }
      >
        {run.version ? <Spinner size={large ? 18 : 14} /> : <Icon size={large ? 21 : 16} aria-hidden="true" />}
        {pill && <span className="truncate">{label}</span>}
      </button>
      <span role="status" className="sr-only">
        {run.version || run.error ? label : ""}
      </span>
      {anchor && <UpdatePopover anchor={anchor} release={update.release} onClose={() => setAnchor(null)} />}
    </>
  );
}

type MenuPoint = { clientX: number; clientY: number; preventDefault: () => void };
function RosterButton({
  onMenu,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { onMenu: (point: MenuPoint) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = () => {
    clearTimeout(timer.current);
  };
  useEffect(() => cancel, []);
  return (
    <button
      {...props}
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" || e.button !== 0) return;
        held.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        const point = { clientX: e.clientX, clientY: e.clientY, preventDefault() {} };
        timer.current = setTimeout(() => {
          held.current = true;
          onMenu(point);
        }, 500);
      }}
      onPointerMove={(e) => {
        if (origin.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 12) cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => {
        e.preventDefault();
        cancel();
        if (!held.current) onMenu(e);
      }}
      onClick={(e) => {
        if (held.current) {
          held.current = false;
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
    />
  );
}
function lifecycleItems(thread: ThreadShell | undefined): MenuItem[] {
  if (!thread) return [];
  const report = (promise: Promise<unknown>) =>
    promise.catch((error: unknown) =>
      toast(error instanceof Error ? error.message : t("sidebarMain.conversationFailed")),
    );
  return [
    {
      label: isSettled(thread) ? t("words.reopen") : t("sidebarMain.markFinished"),
      icon: isSettled(thread) ? <RotateCcwIcon size={14} /> : <CheckIcon size={14} />,
      onSelect: () => report(setThreadDone(thread.id, !isSettled(thread))),
    },
    {
      label: thread.archivedAt ? t("sidebarMain.unarchive") : t("words.archive"),
      icon: <ArchiveIcon size={14} />,
      onSelect: () => report(setThreadArchived(thread.id, !thread.archivedAt)),
    }, // a reopened thread takes its bot's current access
  ];
}
/** Mounted only while open, so usage is read when asked for rather than for the whole session. */ // Exported, the expanded footer opens it
export function AccountMenu({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const email = useAccount((store) => store.state?.person?.email ?? store.details?.person.email ?? "");
  const usagePeak = useUsagePeak(),
    health = useHealthMenuItem(); // Health
  return (
    <Menu
      x={x}
      y={y}
      onClose={onClose}
      items={[
        // (#240) "Your account", with the e-mail beside it once there is one
        {
          label: t("account.menu.account"),
          icon: <CircleUserIcon size={14} />,
          detail: email || undefined,
          onSelect: () => openSettings("account"),
        },
        { label: t("sidebar.menu.mobile"), icon: <SmartphoneIcon size={14} />, onSelect: () => openDialog("mobile") },
        {
          label: t("sidebar.menu.usage"),
          icon: <GaugeIcon size={14} />,
          detail: usagePeak === null ? undefined : t("sidebar.menu.used", { percent: usagePeak }),
          chevron: true,
          onSelect: () => {
            useApp.setState({ settingsPane: "usage" });
            openDialog("settings");
          },
        },
        health,
        { label: t("sidebar.settings"), icon: <SettingsIcon size={14} />, onSelect: () => openDialog("settings") }, // Health, with how many need a look
        "divider",
        {
          label: t("sidebar.menu.logout"),
          icon: <LogOutIcon size={14} />,
          danger: true,
          // What this device kept is readable without a password: it is forgotten before the session goes.
          onSelect: () => void signOutOrSay(),
        },
      ]}
    />
  );
}
