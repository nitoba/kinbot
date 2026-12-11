import { KinbotNameNote } from "./kinbot/KinbotNameNote";
import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  ArrowLeftIcon,
  ArrowRightLeftIcon,
  BrainIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsRightIcon,
  CircleUserIcon,
  ClockIcon,
  FileTextIcon,
  FolderIcon,
  LibraryIcon,
  MonitorIcon,
  PlayIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
} from "../icons";
import { api } from "../lib/api";
import { ModelLabel, ModelPicker, modelDisplayName } from "./ModelPicker";
import { AccessSection } from "./kinbot/AccessLevel";
import { CodingWorkRows } from "./MachinesPane";
import { BotExportDialog } from "./BotArchive";
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>
import { BotMcpSection } from "./McpServers";
import { t3 } from "../lib/t3";
import { Avatar } from "./Avatar";
import { botRole } from "../lib/botRoles";
import { Library } from "./Library";
import { MemoryPane } from "./kinbot/MemoryPane"; // (#66) What <bot> knows about you; the old tab is one disclosure down in it
import { AccessTab } from "./kinbot/AccessTab"; // (#67) What this bot can reach
import { InstructionsTab } from "./Instructions";
import { ThreadFamily } from "./ThreadFamily";
import { SideChatList } from "./SideChat";
import { DevServersRow, runningServers, useDevServers } from "./DevServers";
import { AuditTimeline } from "./AuditTimeline";
import { subagentStatus, threadIdentity } from "../lib/threadFamily";
import { AvatarEditorDialog } from "./AvatarEditor";
import { IconButton, Pill, Switch } from "./ui";
import {
  botMainThreadKey,
  botStatus,
  botThreadStatus,
  openDialog,
  refreshBots,
  refreshRoutineAlerts,
  refreshRoutineRuns,
  selectThread,
  setDetailsOpen,
  toast,
  updateBot,
  updateRoutineAlerts,
  useApp,
  setBotModel,
} from "../store";
import { sharedObjects } from "../lib/objectAvatars";
import { useAvatarDrawing } from "./useAvatarDrawing";
import { ComputerScreen, DesktopCard, useBotTabs, useDesktop } from "./Computer";
import type { Bot, ModelSelection, ScheduledTask } from "../lib/types";

import { chatDraft } from "../lib/chatDrafts";
import { formatTokens, readBotUsage, totalIn } from "../lib/usageApi";
import { BotSpendCard } from "./kinbot/SpendParts"; // Spend and its monthly limit
import { pushDeviceStatus, type PushDeviceStatus } from "../lib/push";
import "./routines.css";
import { anyAlert, effectiveAlerts, routineOwner, routinePlace, taskForBot } from "../lib/routineAlerts";
import {
  changeRoutineEnabled,
  changeRoutineFreshSession,
  chatModelFrom,
  copyWebhookUrl,
  displayTimezone,
  moveRoutineToChat,
  removeRoutine,
  routineDate,
  routineDestination,
  routineHistory,
  scheduleText,
  setRoutineModel,
  testRoutine,
  threadMode,
} from "../lib/routines";
import { t as tr } from "../lib/i18n";
import { roleName } from "./kinbot/SidebarBots";
export { scheduleText } from "../lib/routines";

/**
 * The six sections of the Details panel. At narrow panel widths the inactive tabs show only
 * their icon and the selected one keeps its label, so every destination stays visible and
 * clickable without a hidden carousel (see `.details-tabs` in index.css).
 */
const DETAILS_TABS = [
  {
    id: "details",
    get label() {
      return tr("words.details");
    },
    icon: CircleUserIcon,
  },
  {
    id: "instructions",
    get label() {
      return tr("words.instructions");
    },
    icon: FileTextIcon,
  },
  {
    id: "library",
    get label() {
      return tr("words.library");
    },
    icon: LibraryIcon,
  },
  {
    id: "computer",
    get label() {
      return tr("words.computer");
    },
    icon: MonitorIcon,
  },
  {
    id: "memory",
    get label() {
      return tr("words.memory");
    },
    icon: BrainIcon,
  },
  {
    id: "access",
    get label() {
      return tr("words.access");
    },
    icon: ShieldIcon,
  },
] as const;

export function Details({ bot, threadId }: { bot: Bot; threadId: string | null }) {
  const threads = useApp((s) => s.threads);
  useApp((s) => s.threadData);
  const width = useApp((s) => s.detailsWidth);
  const archived = useApp((s) => s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId);
  const identity = threadId ? threadIdentity(bot, threadId, threads) : bot;
  // Beta → "Settle Bot threads in T3 Code" settles every quiet Bot, so on the main thread settled just means idle.
  const mainSettledByBeta = useApp((s) => s.settings?.beta?.settleBotThreads === true) && threadId === bot.mainThreadId;
  const [showRoutines, setShowRoutines] = useState(false);
  const tab = useApp((s) => s.detailsTab);
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState<"name" | "label" | null>(null);
  const [draft, setDraft] = useState("");
  const [routine, setRoutine] = useState<string | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const allTasks = useApp((s) => s.tasks);
  const allBots = useApp((s) => s.bots);
  const routineRecords = useApp((s) => s.routineAlerts);
  // A routine in a shared project shows up only where it is owned; an ambiguous one appears in each
  // candidate so it can be linked, never in the chat as somebody's result.
  const tasks = useMemo(
    () => allTasks.filter((task) => taskForBot(task, bot, Object.values(allBots), routineRecords)),
    [allTasks, allBots, bot, routineRecords],
  );
  const openRoutine = tasks.find((t) => t.id === routine);
  useEffect(() => {
    setRoutine(null);
    setShowRoutines(false);
  }, [bot.slug]);
  // Another device may have linked a routine or changed its alerts; Details is the place that acts on them.
  useEffect(() => {
    void refreshRoutineAlerts();
  }, []);
  const runKey = tasks
    .filter((task) => (task.runCount ?? 0) > 0)
    .map((task) => `${task.id}:${task.lastRunAt ?? ""}`)
    .join("|");
  const runsStale = useApp((s) => s.routineRunsStale);
  const staleRunKey = tasks
    .filter((task) => (task.runCount ?? 0) > 0 && runsStale[task.id])
    .map((task) => task.id)
    .join("|");
  const [runRetry, setRunRetry] = useState(0);
  useEffect(() => {
    setRunRetry(0);
  }, [runKey]);
  // New-thread and own routines can show a waiting run only when the last observed run is that
  // routine's; these persisted refs are the proof, and a manual turn never matches.
  useEffect(() => {
    const ids = tasks.filter((task) => (task.runCount ?? 0) > 0).map((task) => task.id);
    if (ids.length) void refreshRoutineRuns(ids);
  }, [runKey, runRetry]);
  // A failed or lagging read is retried while Details is open (bounded); it never leaves stale
  // attention on screen, and it stops as soon as the refs catch up.
  useEffect(() => {
    if (!staleRunKey || runRetry >= 10) return;
    const timer = window.setTimeout(() => setRunRetry((count) => count + 1), 6_000);
    return () => window.clearTimeout(timer);
  }, [staleRunKey, runRetry, runKey]);
  const tabs = DETAILS_TABS;

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const ids = tabs.map((entry) => entry.id);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % ids.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + ids.length) % ids.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else return;
    event.preventDefault();
    const id = ids[next];
    useApp.setState({ detailsTab: id });
    requestAnimationFrame(() => tabRefs.current[id]?.focus());
  };

  const routineChat = (text: string) => {
    const draft = chatDraft(bot, bot.mainThreadId);
    draft.setText([draft.getSnapshot().text, text].filter(Boolean).join("\n\n"));
    if (bot.mainThreadId) selectThread(bot, bot.mainThreadId);
    setRoutine(null);
    setDetailsOpen(false);
  };

  const commit = () => {
    if (editing && draft.trim() !== (bot[editing] ?? ""))
      updateBot(bot.slug, { [editing]: editing === "name" ? draft.trim() || bot.name : draft.trim() });
    setEditing(null);
  };

  const role = !archived && threadId === bot.mainThreadId ? botRole(bot) : null;

  return (
    <aside
      className={clsx(
        "bot-details flex h-full shrink-0 flex-col border-l border-line bg-details",
        (showRoutines || openRoutine) && "routine-page",
      )}
      style={{ width }}
      aria-label={tr("details.conversationDetails")}
    >
      <div className="details-header flex h-[52px] shrink-0 items-center justify-end px-3">
        <IconButton
          onClick={() => {
            if (openRoutine) {
              setRoutine(null);
              return;
            }
            if (tab !== "details" || showRoutines) {
              useApp.setState({ detailsTab: "details" });
              setShowRoutines(false);
            } else setDetailsOpen(false);
          }}
          title={tr("words.back")}
          aria-label={tr("words.back")}
          className="details-back mr-auto hidden"
        >
          <ChevronLeftIcon size={20} />
        </IconButton>
        <span className="details-page-title hidden flex-1 text-center text-[17px] font-medium">
          {openRoutine
            ? tr("words.routine")
            : tab === "library"
              ? tr("words.library")
              : tab === "computer"
                ? tr("words.computer")
                : tab === "memory"
                  ? tr("words.memory")
                  : tab === "access"
                    ? tr("words.access")
                    : tab === "instructions"
                      ? tr("words.instructions")
                      : showRoutines
                        ? tr("words.routines")
                        : ""}
        </span>
        <IconButton onClick={() => setDetailsOpen(false)} title={tr("words.hideDetails")} className="details-close">
          <ChevronsRightIcon size={16} />
        </IconButton>
      </div>
      {openRoutine ? (
        <RoutineDetail
          key={`routine-detail:${openRoutine.id}`}
          bot={bot}
          task={openRoutine}
          onBack={() => setRoutine(null)}
          onEdit={() => routineChat(tr("details.editRoutinePrompt", { title: openRoutine.title }))}
        />
      ) : (
        <div className="details-content scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <div
            className={clsx(
              "details-profile flex flex-col items-center pt-1 pb-4",
              (tab !== "details" || showRoutines) && "details-profile-mobile-hidden",
            )}
          >
            <button
              disabled={archived || threadId !== bot.mainThreadId}
              onClick={() => setPicker(true)}
              title={tr("details.changeAvatar")}
              className="rounded-full transition-transform enabled:hover:scale-105"
            >
              <Avatar
                shape={identity.shape}
                color={identity.color}
                material={identity.material}
                picture={identity.avatarImage}
                size={88}
                role={role}
              />
            </button>
            {editing === "name" ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && commit()}
                className="mt-3 w-full bg-transparent text-center text-[18px] font-medium outline-none"
              />
            ) : (
              <button
                disabled={archived || threadId !== bot.mainThreadId}
                onClick={() => {
                  setEditing("name");
                  setDraft(bot.name);
                }}
                className="mt-3 max-w-full rounded-lg px-2 text-[18px] font-medium [overflow-wrap:anywhere] enabled:hover:bg-hover"
              >
                {identity.name}
              </button>
            )}
            {editing === "name" && <KinbotNameNote name={draft} />}
            {role && (
              <span className="mt-1 rounded-full bg-pill-soft px-2 py-0.5 text-[11px] text-muted">{roleName(bot)}</span>
            )}
            {threadId && threads[threadId] && (
              <p className="mt-1 text-[12px] text-muted">
                {subagentStatus(botThreadStatus(bot, threadId))}
                {!mainSettledByBeta && threads[threadId]?.settledOverride === "settled" ? " · Settled" : ""}
              </p>
            )}
            {editing === "label" ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && commit()}
                placeholder={tr("details.addLabel")}
                className="mt-1 w-full bg-transparent text-center text-[13px] text-muted outline-none"
              />
            ) : (
              <button
                disabled={archived}
                onClick={() => {
                  setEditing("label");
                  setDraft(bot.label ?? "");
                }}
                className="mt-0.5 rounded-lg px-2 text-[13px] text-muted enabled:hover:bg-hover"
              >
                {archived ? tr("details.archivedBot") : bot.label || tr("details.addLabel")}
              </button>
            )}
            {editing === "label" && <KinbotNameNote name={draft} />}
            {!archived && threadId === bot.mainThreadId && (
              <Pill
                variant="soft"
                className="profile-edit mt-3 hidden"
                onClick={() => openDialog({ kind: "rename-bot", slug: bot.slug })}
              >
                {tr("words.edit")}
              </Pill>
            )}
          </div>

          <div
            className="details-tabs mb-4 flex justify-center gap-1"
            role="tablist"
            aria-label={tr("details.sections")}
          >
            {tabs.map((entry, index) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.id}
                  ref={(element) => {
                    tabRefs.current[entry.id] = element;
                  }}
                  type="button"
                  role="tab"
                  id={`details-tab-${entry.id}`}
                  aria-selected={tab === entry.id}
                  aria-controls={`details-panel-${entry.id}`}
                  tabIndex={tab === entry.id ? 0 : -1}
                  title={entry.label}
                  onClick={() => useApp.setState({ detailsTab: entry.id })}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  className={clsx(
                    "details-tab inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px]",
                    tab === entry.id ? "bg-active text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  <Icon size={14} className="details-tab-icon" />
                  <span className="details-tab-label">{entry.label}</span>
                </button>
              );
            })}
          </div>

          <div role="tabpanel" id={`details-panel-${tab}`} aria-labelledby={`details-tab-${tab}`}>
            {tab === "details" && (
              <>
                {!showRoutines && (
                  <div className="profile-actions mb-6 hidden overflow-hidden rounded-[20px] bg-card px-4">
                    <ProfileAction
                      icon={<ClockIcon size={20} />}
                      label={tr("words.routines")}
                      detail={tr("details.routinesOn", { count: tasks.filter((t) => t.enabled).length })}
                      onClick={() => setShowRoutines(true)}
                    />
                    <ProfileAction
                      icon={<FileTextIcon size={20} />}
                      label={tr("words.instructions")}
                      onClick={() => useApp.setState({ detailsTab: "instructions" })}
                    />
                    <ProfileAction
                      icon={<BrainIcon size={20} />}
                      label={tr("words.memory")}
                      onClick={() => useApp.setState({ detailsTab: "memory" })}
                    />
                    <ProfileAction
                      icon={<LibraryIcon size={20} />}
                      label={tr("words.library")}
                      onClick={() => useApp.setState({ detailsTab: "library" })}
                    />
                    <ProfileAction
                      icon={<MonitorIcon size={20} />}
                      label={tr("words.computer")}
                      detail={botStatus(bot) === "working" ? tr("words.workingState") : tr("words.idle")}
                      onClick={() => useApp.setState({ detailsTab: "computer" })}
                    />
                  </div>
                )}
                {!showRoutines && !archived && <ModelSection bot={bot} threadId={threadId} />}
                {!showRoutines && !archived && <AccessSection bot={bot} />}
                {!showRoutines && !archived && <ConnectedAppsSection bot={bot} />}
                {!showRoutines && !archived && threadId === bot.mainThreadId && <BotMcpSection bot={bot} />}
                {!showRoutines &&
                  !archived &&
                  (threadId === bot.mainThreadId || threadId === botMainThreadKey(bot)) && (
                    <BotMachineSection bot={bot} />
                  )}
                {!showRoutines && !archived && threadId === bot.mainThreadId && <CodingWorkSection bot={bot} />}
                {!showRoutines && !archived && <BotUsageLine bot={bot} />}
                {!showRoutines && !archived && (
                  <div className="details-spend">
                    <Section title={tr("words.spending")}>
                      <BotSpendCard slug={bot.slug} name={bot.name} />
                    </Section>
                  </div>
                )}
                {/* Spend today, 7 days, month, and the limit */}
                {!showRoutines && threadId && <ThreadFamily bot={bot} threadId={threadId} />}
                {!showRoutines && threadId && <SideChatList parentThreadId={threadId} />}
                {threadId && threadId !== bot.mainThreadId && bot.mainThreadId && (
                  <Pill
                    variant="soft"
                    className="mb-4"
                    onClick={() => bot.mainThreadId && selectThread(bot, bot.mainThreadId)}
                  >
                    <span className="block min-w-0 truncate">{tr("details.backTo", { name: bot.name })}</span>
                  </Pill>
                )}
                {!archived && (
                  <div className={showRoutines ? "" : "profile-routines"}>
                    <DetailsTab
                      bot={bot}
                      tasks={tasks}
                      onOpenRoutine={setRoutine}
                      onCreate={() => routineChat(tr("details.setUpRoutine"))}
                      routinesOnly={showRoutines}
                    />
                  </div>
                )}
              </>
            )}
            {tab === "library" && <Library bot={bot} />}
            {tab === "instructions" && <InstructionsTab bot={bot} />}
            {tab === "computer" && <ComputerTab bot={bot} />}
            {tab === "memory" && <MemoryPane bot={bot} />}
            {tab === "access" && <AccessTab bot={bot} />}
          </div>
        </div>
      )}
      {picker && <AvatarDialog key={bot.slug} bot={bot} onClose={() => setPicker(false)} />}
    </aside>
  );
}

/** Executor's own approval, not a T3 permission mode: it decides whether app writes wait for the Bot. */
function ConnectedAppsSection({ bot }: { bot: Bot }) {
  const executorUrl = useApp((s) => s.executorUrl);
  const [busy, setBusy] = useState(false);
  if (!executorUrl) return null;
  const automatic = bot.executorApproval === "automatic";
  const titleId = `connected-apps-title-${bot.slug}`;
  const noteId = `${titleId}-note`;
  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await updateBot(bot.slug, { executorApproval: on ? "automatic" : "ask" });
    } catch (error) {
      toast(error instanceof Error ? error.message : tr("details.appApprovalFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="details-connected-apps">
      <Section title={tr("details.connectedApps")}>
        <div className="rounded-2xl bg-card px-3.5 py-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div id={titleId} className="text-[17px]">
                {tr("details.autoApproval")}
              </div>
              <p id={noteId} className="mt-1 text-[12px] leading-relaxed text-muted">
                {tr("details.newSessions")}
              </p>
            </div>
            <Switch
              checked={automatic}
              onChange={(on) => void change(on)}
              labelledBy={titleId}
              describedBy={noteId}
              busy={busy}
              disabled={busy}
            />
          </div>
          <p className={`mt-3 text-[13px] leading-relaxed ${automatic ? "text-attention" : "text-muted"}`}>
            {automatic ? tr("details.executorAll", { name: bot.name }) : tr("details.executorAsks", { name: bot.name })}
          </p>
        </div>
      </Section>
    </div>
  );
}

/** Which model answers here. Lives with the Bot's other settings rather than in the writing row. */
function ModelSection({ bot, threadId }: { bot: Bot; threadId: string | null }) {
  const shell = useApp((s) => (threadId ? s.threads[threadId] : undefined));
  const project = useApp((s) => (bot.projectId ? s.projects[bot.projectId] : undefined));
  const model =
    threadId === bot.mainThreadId
      ? chatModelFrom(bot, shell, project)
      : (shell?.modelSelection ?? project?.defaultModelSelection ?? null);
  const change = (selection: ModelSelection) =>
    (threadId && threadId !== bot.mainThreadId
      ? t3.dispatch({ type: "thread.model-selection.set", threadId, modelSelection: selection })
      : setBotModel(bot.slug, selection)
    ).catch((error: unknown) => toast(error instanceof Error ? error.message : tr("details.modelFailed")));
  return (
    <div className="details-model">
      <Section title={tr("words.model")}>
        <div className="flex min-h-11 items-center rounded-2xl bg-card px-2.5 py-1.5">
          <ModelPicker
            value={model}
            onChange={change}
            title={tr("details.chooseModel", { name: bot.name })}
            note={tr("details.modelHint")}
          />
        </div>
      </Section>
    </div>
  ); // The Model picker's title and sentence (delivery 8)
}

/** Which machine hosts this Bot right now, plus native T3 ThreadHandoff ("Move to machine…"). */
export function BotMachineSection({ bot }: { bot: Bot }) {
  // Exported so a test mounts it alone
  const machines = useApp((s) => s.machines);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  if (!machines || machines.length < 2) return null;
  const activeId = bot.activeEnvironmentId ?? bot.environmentId ?? "local";
  const current = machines.find((m) => m.environmentId === activeId || (activeId === "local" && m.local));
  const reachable = machines.filter(
    (m) =>
      m.status === "online" &&
      m.environmentId !== current?.environmentId &&
      (m.route === "local" || m.route === "direct" || m.route === "linked"),
  );
  const others = reachable;
  const offline = Boolean(current && current.status !== "online");

  const moveBot = async () => {
    const dest = target || others[0]?.environmentId;
    if (!dest || !bot.mainThreadId) return;
    setBusy(true);
    try {
      const sourceEnv = current?.local ? undefined : current?.environmentId;
      await api.handoffStart({
        sourceEnvironmentId: sourceEnv,
        threadId: bot.mainThreadId,
        targetEnvironmentId: dest,
        botSlug: bot.slug,
      });
      toast(
        tr("details.moved", { name: bot.name, machine: others.find((m) => m.environmentId === dest)?.label ?? dest }),
      );
      await refreshBots();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr("details.moveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const failover = async () => {
    const dest = target || others.find((m) => m.route === "local" || m.route === "direct")?.environmentId;
    setBusy(true);
    try {
      const res = await api.failoverBot(bot.slug, dest ? { targetEnvironmentId: dest } : {});
      toast(tr("banner.nowActive", { name: bot.name, machine: res.target.label }));
      await refreshBots();
    } catch (error) {
      toast(error instanceof Error ? error.message : tr("details.failoverFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="details-machine">
      <Section title={tr("details.activeMachine")}>
        <div className="rounded-2xl bg-card px-3.5 py-3">
          <div className="flex items-center justify-between gap-2 text-[13.5px]">
            <span className="font-medium">{current?.label ?? tr("words.thisMachine")}</span>
            <span className="text-[12px] text-muted">{offline ? tr("words.offline") : tr("words.online")}</span>
          </div>
          {!bot.adopted && others.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {/* The app's list, not the browser's <select> */}
              <ListSelect
                aria-label={tr("details.destination")}
                value={target || others[0].environmentId}
                onChange={setTarget}
                className="h-8 flex-1 rounded-lg border border-line bg-elevated px-2 text-[12.5px]"
                options={others.map((m) => ({ value: m.environmentId, label: m.label }))}
              />
              {offline ? (
                <Pill variant="soft" disabled={busy} onClick={() => void failover()}>
                  {busy ? tr("words.continuing") : tr("details.continueHere")}
                </Pill>
              ) : (
                <Pill
                  variant="soft"
                  disabled={busy || !bot.mainThreadId}
                  onClick={() => void moveBot()}
                  title={tr("details.handoff")}
                >
                  <ArrowRightLeftIcon size={13} /> {busy ? tr("words.moving") : tr("words.move")}
                </Pill>
              )}
            </div>
          )}
        </div>
      </Section>
    </div>
  );
}

/** This Bot's own "Where coding work runs", over the default in Settings → Machines. Shown once other machines exist. */
function CodingWorkSection({ bot }: { bot: Bot }) {
  const machines = useApp((s) => s.machines);
  const global = useApp((s) => s.settings?.codingWork ?? null);
  if (!machines || machines.length < 2) return null;
  const inherit = tr("details.inherit", { machine: global?.preferred?.label ?? tr("words.thisMachine") });
  return (
    <div className="details-coding-work">
      <Section title={tr("details.whereCoding")}>
        <div className="overflow-hidden rounded-2xl bg-card">
          <CodingWorkRows
            value={bot.codingWork ?? null}
            machines={machines}
            inherit={inherit}
            onChange={(codingWork) => void updateBot(bot.slug, { codingWork })}
          />
        </div>
      </Section>
    </div>
  );
}

/** This Bot's token use this week; the line opens Settings → Usage. */
function BotUsageLine({ bot }: { bot: Bot }) {
  const [total, setTotal] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    readBotUsage(7)
      .then((data) => {
        if (live)
          setTotal(
            data.rows.filter((row) => row.bot === bot.slug).reduce((sum, row) => sum + totalIn(row) + row.output, 0),
          );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [bot.slug]);
  if (total === null) return null;
  return (
    <div className="details-usage mb-5">
      <Section title={tr("words.usage")}>
        <button
          onClick={() => {
            useApp.setState({ settingsPane: "usage" });
            openDialog("settings");
          }}
          className="flex min-h-11 w-full items-center rounded-2xl bg-card px-3.5 text-left text-[13px] text-muted enabled:hover:text-fg"
        >
          {tr("details.weekTokens", { tokens: formatTokens(total) })}
        </button>
      </Section>
    </div>
  );
}

function AvatarDialog({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const bots = useApp((s) => s.bots);
  const shared = useMemo(() => sharedObjects(Object.values(bots)), [bots]);
  const draw = useAvatarDrawing(bot);
  return (
    <AvatarEditorDialog
      initial={{
        shape: bot.shape,
        color: bot.color,
        material: bot.material,
        avatarImage: bot.avatarImage,
        avatarDefinition: bot.avatarDefinition,
      }}
      onSave={(draft) => updateBot(bot.slug, draft)}
      onClose={onClose}
      shared={shared}
      draw={draw}
    />
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-5">
      <div className="mb-1.5 flex items-center px-1 text-[12.5px] text-muted">
        {title}
        <span className="ml-auto">{action}</span>
      </div>
      {children}
    </div>
  );
}

function ProfileAction({
  icon,
  label,
  detail,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  detail?: string;
  onClick: () => void;
}) {
  return (
    <button
      className="flex w-full items-center gap-3 border-b border-line py-4 text-left last:border-0"
      onClick={onClick}
    >
      <span className="text-muted">{icon}</span>
      <span className="flex-1 text-[17px]">{label}</span>
      <span className="text-[15px] text-muted">{detail}</span>
      <ChevronRightIcon size={18} className="text-muted" />
    </button>
  );
}

function DetailsTab({
  bot,
  tasks,
  onOpenRoutine,
  onCreate,
  routinesOnly,
}: {
  bot: Bot;
  tasks: ScheduledTask[];
  onOpenRoutine: (id: string) => void;
  onCreate: () => void;
  routinesOnly: boolean;
}) {
  // Nothing running (or no discovery here) means no section at all: Details stays for what exists.
  const hasDevServers = runningServers(useDevServers(bot)).length > 0;
  const [exporting, setExporting] = useState(false);
  return (
    <>
      <div className={routinesOnly ? "" : "routine-section"}>
        <Section
          title={routinesOnly ? "" : tr("words.routines")}
          action={
            <button
              onClick={onCreate}
              disabled={!bot.projectId}
              aria-label={tr("words.newRoutine")}
              className="flex min-h-9 items-center gap-1 text-fg disabled:opacity-40"
            >
              <PlusIcon size={14} /> {tr("words.new")}
            </button>
          }
        >
          {tasks.length === 0 ? (
            <div
              className={clsx(
                "rounded-2xl px-3.5 py-3 leading-relaxed text-muted",
                routinesOnly
                  ? "flex min-h-[calc(100dvh-322px)] items-center justify-center text-center text-[18px]"
                  : "bg-card text-[13px]",
              )}
            >
              {tr("details.routinesHint")}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl bg-card">
              {tasks.map((t) => (
                <RoutineRow key={t.id} task={t} onOpen={() => onOpenRoutine(t.id)} />
              ))}
            </div>
          )}
        </Section>
      </div>
      {!routinesOnly && (
        <>
          {hasDevServers && (
            <Section title={tr("details.devServers")}>
              <DevServersRow bot={bot} />
            </Section>
          )}
          <div className="notifications-setting">
            <Section title={tr("words.notifications")}>
              <div className="overflow-hidden rounded-2xl bg-card">
                <div className="flex items-center gap-3 px-3.5 py-3">
                  <div className="notifications-label hidden min-w-0 flex-1 text-[17px]">
                    {tr("words.notifications")}
                  </div>
                  <div className="notifications-inline min-w-0 flex-1 text-[13px] text-muted">
                    {tr("details.notifyHint")}
                  </div>
                  <Switch
                    checked={bot.notifications !== false}
                    onChange={(v) => updateBot(bot.slug, { notifications: v })}
                    label={tr("words.notifications")}
                  />
                </div>
                <DevicePushRow />
              </div>
              <p className="notifications-below hidden">{tr("details.notifyTitle")}</p>
            </Section>
          </div>
          <Section title={tr("words.folder")}>
            <div className="flex items-center gap-2 rounded-2xl bg-card px-3.5 py-3 font-mono text-[11.5px] text-muted">
              <FolderIcon size={13} className="shrink-0" />
              <span className="truncate" title={bot.workspaceRoot}>
                {bot.workspaceRoot}
              </span>
            </div>
          </Section>
          <Section title={tr("words.share")}>
            <button
              type="button"
              onClick={() => setExporting(true)}
              className="min-h-11 w-full rounded-2xl bg-card px-3.5 text-left text-[13px] hover:bg-hover"
            >
              {tr("details.exportBot")}
            </button>
          </Section>
          {exporting && <BotExportDialog bot={bot} onClose={() => setExporting(false)} />}
          <AuditTimeline bot={bot} />
        </>
      )}
    </>
  );
}

function DevicePushRow() {
  const [status, setStatus] = useState<PushDeviceStatus | null>(null);
  useEffect(() => {
    void pushDeviceStatus().then(setStatus);
  }, []);
  const stateLabel = !status
    ? null
    : !status.supported || !status.secure
      ? tr("words.unavailable")
      : status.subscribed
        ? "On"
        : tr("words.off");
  return (
    <button
      type="button"
      onClick={() => {
        useApp.setState({ settingsPane: "notifications" });
        openDialog("settings");
      }}
      className="flex min-h-10 w-full items-center justify-between border-t border-line px-3.5 py-2.5 text-left text-[12.5px] text-muted transition-colors hover:bg-hover hover:text-fg"
    >
      <span>{tr("details.pushDevice")}</span>
      <span className="flex items-center gap-1.5 font-medium">
        {stateLabel && (
          <span
            className={clsx(
              "rounded-full px-2 py-0.5 text-[11px]",
              status?.subscribed ? "bg-active text-fg" : "text-muted",
            )}
          >
            {stateLabel}
          </span>
        )}
        <ChevronRightIcon size={14} className="text-muted" />
      </span>
    </button>
  );
}

function RoutineRow({ task, onOpen }: { task: ScheduledTask; onOpen: () => void }) {
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const timezone = useApp((s) => s.settings?.timezone ?? "");
  const runRef = useApp((s) => s.routineRuns[task.id]);
  const stale = useApp((s) => s.routineRunsStale[task.id] === true);
  // The conversation that produced the verified run wins over a task that was just moved to
  // another thread: a waiting run A must still be visible while task.threadId already points at B.
  const thread = useApp((s) => {
    const id = runRef?.threadId ?? task.threadId;
    return id ? s.threads[id] : undefined;
  });
  // Only the run we observed for this routine counts: a manual turn in the same conversation has
  // its own latestRunId and must not be labelled as routine attention or failure.
  const currentRun = !stale && !!runRef && !!thread?.latestRunId && thread.latestRunId === runRef.runId;
  const needsAttention = currentRun && !!thread?.pendingRuntimeRequest && !thread.archivedAt;
  const failed =
    task.lastRunStatus === "failed" || (currentRun && (thread?.activityRunStatus ?? thread?.status) === "failed");
  const stateText = needsAttention
    ? tr("details.needsAttention")
    : failed
      ? tr("details.failedDot")
      : stale && !!runRef
        ? tr("details.unavailableDot")
        : task.blockedByPolicy
          ? tr("details.blockedDot")
          : !task.enabled
            ? tr("details.pausedDot")
            : "";
  const toggle = async (enabled: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await changeRoutineEnabled(task, enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("details.routineFailed"));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return (
    <div className="border-b border-line last:border-0">
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <button onClick={onOpen} className="min-w-0 flex-1 text-left hover:text-muted">
          <span className="block truncate text-[13.5px]">{task.title}</span>
          <span
            className={clsx(
              "block text-[12px]",
              needsAttention ? "text-attention" : failed ? "text-danger" : "text-muted",
            )}
          >
            {stateText}
            {scheduleText(task, timezone)}
          </span>
        </button>
        <span className={pending ? "opacity-50" : ""}>
          <Switch
            checked={task.enabled}
            disabled={pending}
            busy={pending}
            onChange={(v) => void toggle(v)}
            label={tr("details.enabled", { title: task.title })}
          />
        </span>
      </div>
      {error && (
        <p role="alert" className="px-3.5 pb-2 text-[12px] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function RoutineDetail({
  bot,
  task,
  onBack,
  onEdit,
}: {
  bot: Bot;
  task: ScheduledTask;
  onBack: () => void;
  onEdit: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const [error, setError] = useState("");
  // A failure from the model control is shown in that card, next to the control that can retry it.
  const [errorAt, setErrorAt] = useState<"page" | "card">("page");
  const [confirmBack, setConfirmBack] = useState(false);
  const timezone = displayTimezone(useApp((s) => s.settings?.timezone ?? ""));
  // Older T3 versions keep every bound routine in the same conversation and ignore a mode.
  const modes = useApp((s) => s.runtimeFeatures.scheduledTaskThreadModes);
  const mode = threadMode(task);
  const destination = routineDestination(task, bot);
  const ownThreadId = destination === "own" ? task.threadId : null;
  const ownThread = useApp((s) => (ownThreadId ? s.threads[ownThreadId] : undefined));
  const chatThread = useApp((s) => (bot.mainThreadId ? s.threads[bot.mainThreadId] : undefined));
  const project = useApp((s) => (bot.projectId ? s.projects[bot.projectId] : undefined));
  const chatModel = chatModelFrom(bot, chatThread, project);
  const providers = useApp((s) => s.providers);
  const bots = useApp((s) => s.bots);
  const records = useApp((s) => s.routineAlerts);
  const owner = routineOwner(task, Object.values(bots), records);
  const ambiguous = owner.kind === "ambiguous";
  const nameOf = (selection: ModelSelection | null | undefined) =>
    modelDisplayName(selection, providers) || tr("details.itsModel");
  const model =
    destination === "own"
      ? (ownThread?.modelSelection ?? task.modelSelection ?? null)
      : destination === "chat"
        ? chatModel
        : (task.modelSelection ?? null);
  // A run in progress owns the thread until it ends; moving the routine then is a change nobody asked for.
  const running = task.lastRunStatus === "running";
  const picker = useRef<HTMLButtonElement>(null);
  const modelAction = useRef<HTMLButtonElement>(null);
  const backAction = useRef<HTMLButtonElement>(null);
  const confirmBox = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const previousDestination = useRef(destination);
  const busyBlock = pending === "model" || pending === "move" || pending === "back" || pending === "fresh";
  // The region is mounted empty: a node that appears already filled is not announced by every reader.
  const announce = (text: string) => {
    const node = status.current;
    if (!node) return;
    node.textContent = "";
    window.setTimeout(() => {
      if (status.current === node) node.textContent = text;
    }, 20);
  };
  // Moving the routine replaces the control that had focus; send it to the control that appears.
  useEffect(() => {
    if (previousDestination.current === destination) return;
    previousDestination.current = destination;
    (destination === "own" ? picker : modelAction).current?.focus();
  }, [destination]);
  useEffect(() => {
    if (!confirmBack) return;
    confirmBox.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [confirmBack]);
  const action = async (label: string, work: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    setError("");
    setErrorAt(label === "model" ? "card" : "page");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("details.routineFailed"));
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  // In the chat, the chat owns the model: the move needs its own step, and the sheet asks for it.
  const chooseModel = (selection: ModelSelection) => {
    if (destination === "chat") return;
    void action("model", async () => {
      await setRoutineModel(task, bot, selection);
      announce(tr("details.modelSet", { model: nameOf(selection) }));
    });
  };
  // The sheet owns this step: it stays open, with the pick, until the move really worked.
  const moveOut = async (selection: ModelSelection) => {
    if (busy.current) throw new Error(tr("details.busy"));
    busy.current = true;
    setPending("move");
    setError("");
    try {
      await setRoutineModel(task, bot, selection);
      announce(tr("details.movedOwn", { model: nameOf(selection) }));
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  const moveBack = () => {
    void action("back", async () => {
      await moveRoutineToChat(task, bot);
      setConfirmBack(false);
      announce(tr("details.backInChat"));
    });
  };
  const destinationNote =
    destination === "chat"
      ? tr("details.runsChat", { name: bot.name })
      : destination === "own"
        ? !ownThread?.latestRunId
          ? tr("details.runsOwnEmpty", { model: nameOf(model) })
          : ownThread.archivedAt
            ? tr("details.runsOwn", { model: nameOf(model) })
            : tr("details.runsOwnSummary", { model: nameOf(model), name: bot.name })
        : destination === "own-pending"
          ? tr("details.firstRun")
          : (task.runCount ?? 0) > 0
            ? tr("details.newThreadSummary", { name: bot.name })
            : tr("details.newThread");
  const freshNote =
    mode === "fresh_session"
      ? destination === "chat"
        ? tr("details.freshKeeps", { name: bot.name })
        : tr("details.freshRuns")
      : destination === "chat"
        ? tr("details.continuesChat")
        : tr("details.continuesRuns");
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 pb-6">
      <div className="routine-detail-back mb-3 flex items-center gap-2">
        <IconButton onClick={onBack} aria-label={tr("details.backRoutines")}>
          <ArrowLeftIcon size={16} />
        </IconButton>
        <span className="text-[14px] font-medium">{tr("words.routine")}</span>
      </div>
      <div className="mb-4 flex flex-col items-center gap-2 pt-2 text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-card text-muted">
          <ClockIcon size={20} />
        </span>
        <div className="max-w-full break-words text-[16px] font-medium">{task.title}</div>
        <div className="text-[13px] text-muted">
          {!task.enabled && tr("details.pausedDot")}
          {scheduleText(task, timezone)}
        </div>
      </div>
      <div className="mb-5 flex flex-wrap justify-center gap-2">
        <Pill
          variant="soft"
          disabled={!!pending}
          onClick={() => void action("state", () => changeRoutineEnabled(task, !task.enabled))}
        >
          {pending === "state" ? tr("words.saving") : task.enabled ? tr("words.pause") : tr("words.resume")}
        </Pill>
        <Pill variant="soft" disabled={!!pending} onClick={onEdit}>
          {tr("words.edit")}
        </Pill>
        {task.schedule.type !== "webhook" && (
          <Pill
            disabled={!!pending || task.lastRunStatus === "running"}
            onClick={() =>
              void action("test", async () => {
                await testRoutine(task);
                if (destination === "own" && task.threadId)
                  toast(tr("details.testStarted"), {
                    href: "#",
                    label: tr("words.open"),
                    open: () => selectThread(bot, task.threadId!),
                  });
                else if (destination !== "chat") toast(tr("details.testNewThread"));
              })
            }
          >
            <PlayIcon size={12} className="kin-icon-solid" />
            {pending === "test" || task.lastRunStatus === "running" ? tr("words.runningMore") : tr("words.test")}
          </Pill>
        )}
      </div>
      {error && errorAt === "page" && (
        <p role="alert" id="routine-error" className="mb-4 break-words text-[13px] text-danger">
          {error}
        </p>
      )}
      {task.blockedByPolicy && (
        <p role="status" className="mb-4 break-words rounded-2xl bg-card px-3.5 py-3 text-[13px]">
          {tr("details.blockedBy", { reason: task.blockedByPolicy })}
        </p>
      )}
      {ambiguous && (
        <div className="mb-4 rounded-2xl bg-card px-3.5 py-3 text-[13px]">
          <p className="text-muted">{tr("details.noOwner")}</p>
          <button
            type="button"
            disabled={!!pending}
            onClick={() =>
              void action("link", async () => {
                await updateRoutineAlerts(task.id, { bot: bot.slug });
                announce(tr("details.linked", { name: bot.name }));
              })
            }
            className="mt-1 flex min-h-10 items-center text-fg hover:underline disabled:text-muted disabled:hover:no-underline max-sm:min-h-11"
          >
            <span className="block min-w-0 truncate">
              {pending === "link" ? tr("details.linking") : tr("details.linkTo", { name: bot.name })}
            </span>
          </button>
        </div>
      )}
      <Section title={tr("details.instruction")}>
        <div className="whitespace-pre-wrap break-words rounded-2xl bg-card px-3.5 py-3 text-[13.5px]">
          {task.prompt}
        </div>
      </Section>
      <Section title={tr("words.whenRun")}>
        <div className="rounded-2xl bg-card px-3.5 py-3 text-[13px]">
          {scheduleText(task, timezone)}
          {!task.enabled && (
            <p className="mt-1 text-muted">
              {task.schedule.type === "webhook" ? tr("details.pausedWebhook") : tr("details.pausedSchedule")}
            </p>
          )}
          {task.schedule.type === "fixed_time" && (
            <p className="mt-1 text-[12px] text-muted">{tr("details.serverClock")}</p>
          )}
        </div>
      </Section>
      <Section title={tr("details.whereRuns")}>
        <div
          role="group"
          aria-label={tr("details.whereRuns")}
          className={clsx("rounded-2xl bg-card px-3.5 py-3 text-[13px]", busyBlock && "opacity-60")}
          aria-busy={busyBlock || undefined}
        >
          {destination === "chat" ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <ModelLabel value={chatModel} wrap />
              </div>
              <p id="routine-destination-note" className="mt-1 text-[12px] leading-relaxed text-muted">
                {destinationNote}
              </p>
              <ModelPicker
                value={chatModel}
                onChange={chooseModel}
                trigger={(open) => (
                  <button
                    ref={modelAction}
                    type="button"
                    onClick={open}
                    disabled={running}
                    aria-haspopup="dialog"
                    aria-describedby={`routine-destination-note${error && errorAt === "card" ? " routine-error" : ""}`}
                    className="mt-1 flex min-h-10 items-center text-[13px] text-fg hover:underline disabled:text-muted disabled:hover:no-underline max-sm:min-h-11"
                  >
                    {tr("details.ownModel")}
                  </button>
                )}
                title={tr("details.modelRoutine")}
                note={tr("details.ownMeans", { name: bot.name })}
                confirmStep={{
                  title: tr("details.moveAsk"),
                  describe: () => <>{tr("details.moveText", { name: bot.name })}</>,
                  actionLabel: tr("details.moveRoutine"),
                  busyLabel: tr("words.moving"),
                  unavailable: running ? tr("details.moveBusy") : undefined,
                  onConfirm: moveOut,
                }}
              />
            </>
          ) : (
            <>
              <ModelPicker
                value={model}
                onChange={chooseModel}
                triggerRef={picker}
                triggerClassName="min-h-11"
                describedBy={`routine-destination-note${error && errorAt === "card" ? " routine-error" : ""}`}
                title={tr("details.modelRoutine")}
              />
              <p id="routine-destination-note" className="mt-1 text-[12px] leading-relaxed text-muted">
                {destinationNote}
              </p>
            </>
          )}
          {destination === "own" && (
            <div className="mt-1 flex flex-wrap items-center gap-x-4">
              {!!ownThread?.latestRunId && (
                <button
                  type="button"
                  className="flex min-h-10 items-center text-[13px] text-fg hover:underline max-sm:min-h-11"
                  onClick={() => {
                    if (task.threadId) selectThread(bot, task.threadId);
                  }}
                >
                  {tr("words.openConversation")}
                </button>
              )}
              <button
                ref={backAction}
                type="button"
                onClick={() => setConfirmBack(true)}
                disabled={running}
                className="flex min-h-10 items-center text-[13px] text-fg hover:underline disabled:text-muted disabled:hover:no-underline max-sm:min-h-11"
              >
                {tr("details.moveBack")}
              </button>
            </div>
          )}
          {running && destination !== "new-thread" && (
            <p className="mt-1 text-[12px] text-muted">{tr("details.moveBusy")}</p>
          )}
          {error && errorAt === "card" && (
            <p role="alert" id="routine-error" className="mt-2 break-words text-[13px] text-danger">
              {error}
            </p>
          )}
          {confirmBack && (
            <div ref={confirmBox} className="mt-2.5 border-t border-line pt-2.5">
              <p className="text-[13px]">{tr("details.moveBackAsk", { name: bot.name })}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Pill variant="soft" disabled={pending === "back" || running} onClick={moveBack}>
                  {pending === "back" ? tr("words.moving") : tr("details.moveBackShort")}
                </Pill>
                <Pill
                  variant="soft"
                  disabled={pending === "back"}
                  onClick={() => {
                    setConfirmBack(false);
                    backAction.current?.focus();
                  }}
                >
                  {tr("details.keepHere")}
                </Pill>
              </div>
            </div>
          )}
          {modes && destination !== "new-thread" && (
            <>
              <div className="mt-2.5 flex items-center gap-3 border-t border-line pt-2.5">
                <span className="flex-1" id="routine-fresh-label">
                  {tr("details.freshEach")}
                </span>
                <Switch
                  labelledBy="routine-fresh-label"
                  describedBy="routine-fresh-note"
                  busy={pending === "fresh"}
                  disabled={!!pending}
                  checked={mode === "fresh_session"}
                  onChange={(on) =>
                    void action("fresh", async () => {
                      await changeRoutineFreshSession(task, bot, on);
                      announce(on ? tr("details.nowFresh") : tr("details.nowContinues"));
                    })
                  }
                />
              </div>
              <p id="routine-fresh-note" className="mt-1 text-[12px] leading-relaxed text-muted">
                {freshNote}
              </p>
            </>
          )}
          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" ref={status} />
        </div>
      </Section>
      <Section title={tr("words.notifications")}>
        <RoutineNotifications bot={bot} task={task} />
      </Section>
      {task.schedule.type === "webhook" && <WebhookDetails task={task} />}
      <RoutineHistory task={task} timezone={timezone} bot={bot} />
      {confirm ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1 text-[13px]">{tr("details.deleteAsk")}</span>
          <Pill variant="soft" disabled={!!pending} onClick={() => setConfirm(false)}>
            {tr("words.cancel")}
          </Pill>
          <Pill
            variant="danger"
            disabled={!!pending}
            onClick={() =>
              void action("delete", async () => {
                await removeRoutine(task);
                onBack();
              })
            }
          >
            {pending === "delete" ? tr("words.deleting") : tr("words.delete")}
          </Pill>
        </div>
      ) : (
        <button
          onClick={() => setConfirm(true)}
          className="flex min-h-10 items-center gap-2 px-1 text-[13px] text-danger hover:underline"
        >
          <TrashIcon size={13} /> {tr("details.deleteRoutine")}
        </button>
      )}
    </div>
  );
}
function RoutineNotifications({ bot, task }: { bot: Bot; task: ScheduledTask }) {
  const records = useApp((s) => s.routineAlerts);
  const [device, setDevice] = useState<PushDeviceStatus | null>(null);
  const [pending, setPending] = useState<"finished" | "failed" | "waiting" | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  useEffect(() => {
    void pushDeviceStatus().then(setDevice);
  }, []);
  const place = routinePlace(task, bot);
  const alerts = effectiveAlerts(records[task.id], place);
  const toggle = async (kind: "finished" | "failed" | "waiting", on: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setPending(kind);
    setError("");
    try {
      await updateRoutineAlerts(task.id, { alerts: { [kind]: on } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("details.notifySaveFailed"));
    } finally {
      busy.current = false;
      setPending(null);
    }
  };
  const blocked = !!device && device.permission !== "granted";
  const noPush = !!device && device.supported && device.secure && device.permission === "granted" && !device.subscribed;
  const rows = [
    ["finished", tr("words.finished"), tr("details.runDone")],
    ["failed", tr("words.failed"), tr("details.runError")],
    ["waiting", tr("words.needsAttentionTitle"), tr("details.runWaiting")],
  ] as const;
  return (
    <div className="rounded-2xl bg-card px-3.5 py-3 text-[13px]">
      <p className="text-muted">
        {place === "chat"
          ? tr("details.notifyMain")
          : place === "new"
            ? tr("details.notifyThread")
            : tr("details.notifyOwn")}
      </p>
      <div className="mt-1">
        {rows.map(([kind, label, hint]) => (
          <div key={kind} className="flex min-h-11 items-center gap-3 border-t border-line py-2 first:border-0">
            <span className="min-w-0 flex-1">
              <span className="block">{label}</span>
              <span className="block text-[12px] text-muted">{hint}</span>
            </span>
            <Switch
              checked={alerts[kind]}
              disabled={!!pending || bot.notifications === false}
              busy={pending === kind}
              onChange={(on) => void toggle(kind, on)}
              label={tr("details.notifyLabel", { label })}
            />
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-1 break-words text-[12px] text-danger">
          {error}
        </p>
      )}
      {bot.notifications === false ? (
        <p role="status" className="mt-1 text-muted">
          {tr("details.notifyOff")}
        </p>
      ) : blocked ? (
        <p role="status" className="mt-1 text-muted">
          {tr("details.noNotify")}
        </p>
      ) : noPush ? (
        <p role="status" className="mt-1 text-muted">
          {tr("details.pushOffTab")}
        </p>
      ) : (
        !anyAlert(alerts) && (
          <p role="status" className="mt-1 text-muted">
            {tr("details.muted")}
          </p>
        )
      )}
      {(blocked || noPush) && (
        <button
          type="button"
          onClick={() => {
            useApp.setState({ settingsPane: "notifications" });
            openDialog("settings");
          }}
          className="mt-1 flex min-h-10 items-center text-fg hover:underline max-sm:min-h-11"
        >
          {tr("details.openDevice")}
        </button>
      )}
    </div>
  );
}

function RoutineHistory({ task, timezone, bot }: { task: ScheduledTask; timezone: string; bot: Bot }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof routineHistory>> | null>(null);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    routineHistory(task.id, controller.signal)
      .then(setResult)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : tr("details.historyFailed"));
      });
    return () => controller.abort();
  }, [task.id, task.lastRunAt, task.lastRunStatus, task.runCount, revision]);
  // Opening the history also proves the newest run for the list's attention state.
  useEffect(() => {
    if (!result) return;
    const latest = result.rows
      .filter((row) => row.source === "execution" && row.threadId)
      .sort((left, right) => right.at.localeCompare(left.at))[0];
    if (!latest?.threadId) return;
    useApp.setState((state) => {
      const current = state.routineRuns[task.id];
      if (current && current.at >= latest.at) return {};
      return {
        routineRuns: {
          ...state.routineRuns,
          [task.id]: { threadId: latest.threadId!, runId: latest.runId ?? "", at: latest.at, status: latest.status },
        },
      };
    });
  }, [result, task.id]);
  return (
    <Section
      title={tr("words.history")}
      action={
        <button className="min-h-9 hover:text-fg" onClick={() => refresh((r) => r + 1)}>
          {tr("words.refresh")}
        </button>
      }
    >
      <div className="rounded-2xl bg-card px-3.5 py-3 text-[13px] text-muted">
        {error ? (
          <p role="status">{error}</p>
        ) : !result ? (
          <p role="status">{tr("words.loading")}</p>
        ) : (
          <>
            {!result.observing && (
              <p role="status" className="mb-2">
                {tr("details.historyUnavailable")}
              </p>
            )}
            {!result.rows.length && <p>{tr("details.noHistory")}</p>}
            {result.rows.map((row) => (
              <div key={row.id} className="border-b border-line py-2 last:border-0">
                <span className="capitalize text-fg">{row.status.replaceAll("_", " ")}</span>
                <div className="mt-1 text-[12px]">{routineDate(row.at, timezone)}</div>
                {row.threadId && row.runId && (
                  <button
                    className="mt-1 min-h-10 text-fg hover:underline max-sm:min-h-11"
                    onClick={() => {
                      if (row.threadId) selectThread(bot, row.threadId);
                    }}
                  >
                    {tr("words.openConversation")}
                  </button>
                )}
              </div>
            ))}
            {result.incomplete && <p className="mt-2 text-[12px]">{tr("details.historyMissing")}</p>}
          </>
        )}
      </div>
    </Section>
  );
}
function WebhookDetails({ task }: { task: ScheduledTask }) {
  const [error, setError] = useState("");
  return (
    <Section title={tr("details.webhookUrl")}>
      <div className="space-y-3 rounded-2xl bg-card px-3.5 py-3 text-[13px]">
        <p className="text-muted">{tr("details.webhookText")}</p>
        <Pill
          variant="soft"
          onClick={() =>
            void copyWebhookUrl(task)
              .then(() => toast(tr("words.copied")))
              .catch(() => setError(tr("details.webhookFailed")))
          }
        >
          {tr("words.copy")}
        </Pill>
        {error && (
          <p role="alert" className="text-muted">
            {error}
          </p>
        )}
      </div>
    </Section>
  );
}

function ComputerTab({ bot }: { bot: Bot }) {
  const desktop = useDesktop();
  return desktop ? <DesktopCard bot={bot} /> : <BrowserTab bot={bot} />;
}

function BrowserTab({ bot }: { bot: Bot }) {
  const tabs = useBotTabs(bot.mainThreadId);
  const tab = tabs?.[tabs.length - 1];
  const open = () => openDialog({ kind: "computer", slug: bot.slug });
  return (
    <div>
      <button onClick={open} className="block w-full overflow-hidden rounded-2xl border border-line bg-card text-left">
        {tab && bot.mainThreadId ? (
          <ComputerScreen
            threadId={bot.mainThreadId}
            tabId={tab.tabId}
            interactive={false}
            use="thumb"
            className="pointer-events-none aspect-[16/10] w-full"
          />
        ) : (
          <div className="grid aspect-[16/10] place-items-center text-center text-[13px] text-muted">
            <div>
              <MonitorIcon size={22} className="mx-auto mb-2 opacity-60" />
              {tabs === null ? tr("details.waking") : tr("details.asleep")}
            </div>
          </div>
        )}
      </button>
      <div className="mt-2 flex items-center px-1 text-[12px] text-muted">
        <span className="min-w-0 flex-1 truncate">
          {tab ? tab.title || tab.url : tr("details.screen", { name: bot.name })}
        </span>
        {tab && (
          <button onClick={open} className="ml-2 shrink-0 text-fg hover:underline">
            {tr("words.open")}
          </button>
        )}
      </div>
    </div>
  );
}
