// The editor beside the Routines list ("Routine Editor" in docs/design). It edits one routine, or starts a new
// one: Setup (what it does and when) and History, "Run now" in the header, delete, Cancel and Save in the footer. The
// banner above Setup is the routine's state: what failed, what it waits for, that it is paused or running.
import { clsx } from "clsx";
import { ArrowLeftIcon, CheckIcon, PlayIcon, TrashIcon, XIcon } from "../../icons";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  draftErrors,
  draftOf,
  emptyDraft,
  isDirty,
  rebase,
  type DraftErrors,
  type RoutineDraft,
} from "../../lib/kinbot/routineDraft";
import { deleteRoutine, finishedAlert, runNow, saveDraft, setPaused } from "../../lib/kinbot/routineActions";
import { rovingKeys } from "../../lib/kinbot/roving";
import { nextText, type RoutineView } from "../../lib/kinbot/routines";
import { loadRoutineModels, useRoutineModels } from "../../lib/kinbot/routineModels";
import { cheaperModel, sameModel as sameChoice } from "../../../../shared/model.mts";
import { routineDestination, copyWebhookUrl, chatModelFrom, type RoutineTask } from "../../lib/routines";
import type { Bot, ModelSelection, ScheduledTask } from "../../lib/types";
import { openNeeds, selectThread, toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { modelDisplayName } from "../ModelPicker";
import { RoutineHealth } from "./RoutineHealth";
import { RoutineRuns } from "./RoutineRuns";
import { RoutineSetup } from "./RoutineSetup";
import { RoutineSpend } from "./SpendParts";

const TABS = ["setup", "history"] as const;
type Tab = (typeof TABS)[number];
export type NewRoutine = { idea?: Partial<RoutineDraft>; /** The bot a new routine starts on. */ bot?: string };

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

/** The model a routine runs on, from where it runs: the chat's, its own conversation's, or what T3 stored. */
function useRoutineModel(task: ScheduledTask | null, bot: Bot | undefined): ModelSelection | null {
  const chat = useApp((s) => (bot?.mainThreadId ? s.threads[bot.mainThreadId] : undefined));
  const own = useApp((s) => (task?.threadId ? s.threads[task.threadId] : undefined));
  const project = useApp((s) => (bot?.projectId ? s.projects[bot.projectId] : undefined));
  if (!bot) return null;
  const chatModel = chatModelFrom(bot, chat, project);
  if (!task) return chatModel;
  const place = routineDestination(task, bot);
  return place === "chat"
    ? chatModel
    : place === "own"
      ? (own?.modelSelection ?? task.modelSelection ?? null)
      : (task.modelSelection ?? null);
}

export function RoutineEditor({
  view,
  creating,
  bots,
  now,
  zone,
  zoneNote,
  narrow,
  overlay = false,
  offline,
  onBack,
  onClose,
  onSaved,
  onDeleted,
  onDirty,
  deleted = false,
}: {
  view: RoutineView | null;
  creating: NewRoutine | null;
  bots: Bot[];
  now: number;
  /** The T3 server's zone: every time in the form is on its clock. */
  zone: string;
  /** That zone, named, when it reads differently from the person's own. */
  zoneNote: string | null;
  narrow: boolean;
  /** Drawn over the list (#148): it closes on Cancel and has its own close button. */
  overlay?: boolean;
  offline: boolean;
  onBack: () => void;
  /** After Cancel on a new routine, or when the routine is gone. */
  onClose: () => void;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  /** Whether the form holds changes not yet saved, so the page can ask before it closes the form. */
  onDirty: (dirty: boolean) => void;
  /** The routine was deleted elsewhere while the form held changes: they can only be saved as a new routine. */
  deleted?: boolean;
}) {
  const records = useApp((s) => s.routineAlerts);
  const task = view?.task ?? null;
  const [slug, setSlug] = useState(() => creating?.bot ?? bots[0]?.slug ?? "");
  // A routine deleted elsewhere saves as new: on its own bot while that bot is still here, else on one that is.
  const [chosen, setChosen] = useState<string | null>(null);
  const held = view?.bot && (!deleted || (!chosen && bots.some((b) => b.slug === view.bot.slug))) ? view.bot : null;
  const bot = held ?? bots.find((b) => b.slug === (chosen ?? slug)) ?? bots[0];
  const model = useRoutineModel(task, bot);
  // Saved as new, a routine deleted elsewhere answers in the chosen bot's chat on its model: say that, not the old place.
  const live = deleted ? null : task;
  const chatModel = useRoutineModel(null, bot);
  const notify = bot ? finishedAlert(task, bot, records) : true;

  // What the form opens with. It follows T3 (a save, another device) until the person has changed something.
  const initial = useMemo<RoutineDraft | null>(() => {
    if (!bot) return null;
    const open = { botSlug: bot.slug, notifyFinished: notify, model, zone };
    return task ? draftOf(task, open) : emptyDraft(open, creating?.idea);
  }, [task, bot, notify, model, zone, creating]);
  const [draft, setDraft] = useState(initial);
  const [base, setBase] = useState(initial);
  // T3 moved on (a save, another device): the form follows it, keeping only what the person has changed.
  const stamp = JSON.stringify(initial);
  const [seen, setSeen] = useState(stamp);
  if (seen !== stamp) {
    setSeen(stamp);
    setDraft(draft && base && initial && isDirty(draft, base) ? rebase(draft, base, initial) : initial);
    setBase(initial);
  }

  const [tab, setTab] = useState<Tab>("setup");
  const ids = useId();
  const [pending, setPending] = useState<"save" | "run" | "pause" | "delete" | null>(null);
  const [failure, setFailure] = useState<{ what: string; why: string; retry: () => void } | null>(null);
  const [shown, setShown] = useState<DraftErrors>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busy = useRef(false);

  const dirty = !!draft && !!base && isDirty(draft, base);
  // (#71) The hint offers a cheaper model of the chosen one's provider; the check says when T3 ran a run elsewhere.
  const providers = useApp((s) => s.providers);
  const preferences = useApp((s) => s.providerModelPreferences);
  const draftModel = draft?.model ?? null;
  const cheaper = useMemo(
    () => (draftModel ? cheaperModel(draftModel, providers, preferences) : null),
    [draftModel, providers, preferences],
  );
  const lastRun = useRoutineModels((s) => (task ? s.runs[task.id] : undefined));
  const lastRunKey = `${task?.id ?? ""}:${task?.lastRunAt ?? ""}`;
  useEffect(() => {
    void loadRoutineModels(lastRunKey);
  }, [lastRunKey]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  if (!bot || !draft || !initial || !base) {
    return <p className="p-4 text-[13px] text-muted">Create a bot first, then give it routines.</p>;
  }

  const act = async (label: NonNullable<typeof pending>, what: string, work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    setFailure(null);
    try {
      await work();
    } catch (cause) {
      // The form stays as it was: Try again does the same thing again.
      setFailure({ what, why: message(cause, "T3 Code didn't answer."), retry: () => void act(label, what, work) });
    } finally {
      busy.current = false;
      setPending(null);
    }
  };

  const save = () => {
    const found = draftErrors(draft, now);
    setShown(found);
    if (Object.keys(found).length) return;
    void act("save", `Couldn't save ${draft.title || "this routine"}`, async () => {
      const over = deleted ? null : task;
      const saved = await saveDraft({
        draft: over ? draft : { ...draft, taskId: null, botSlug: bot.slug },
        task: over,
        bot,
        base,
        now,
      });
      setBase(draft);
      setShown({});
      const next = saved.nextRunAt && saved.enabled ? ` · next run ${nextText(saved.nextRunAt, now, zone)}` : "";
      const alert = saved.alertUnsaved ? " · its alert setting didn't save, set it again" : "";
      toast(`${saved.title} ${over ? "saved" : "created"}${next}${alert}`);
      onSaved(saved.id);
    });
  };
  const cancel = () => {
    setDraft(base);
    setShown({});
    setFailure(null);
    if (!task || narrow || overlay) onClose();
  };
  const run = () => {
    if (!task) return;
    void act("run", `Couldn't run ${task.title}`, async () => {
      await runNow(task);
      toast(`${task.title} started`);
    });
  };
  const pause = (paused: boolean) => {
    if (!task) return;
    void act(
      "pause",
      `Couldn't ${paused ? "pause" : "resume"} ${task.title}`,
      async () => void (await setPaused(task, paused)),
    );
  };

  const place = live ? routineDestination(live, bot) : "chat";
  const where = {
    text:
      place === "chat"
        ? `${bot.name}'s chat`
        : place === "new-thread"
          ? "A new conversation each run"
          : `Its own conversation · ${live?.title ?? ""}`,
    open: live?.threadId && place === "own" ? () => selectThread(bot, live.threadId as string) : null,
  };
  const modelNote = !live
    ? `Each run starts on this model. One other than ${bot.name}'s chat gets a conversation of its own.`
    : place === "chat"
      ? `Follows ${bot.name}'s chat. Give the routine a conversation of its own from ${bot.name}'s details to pick another.`
      : place === "own"
        ? "Changes the model of its own conversation."
        : place === "own-pending"
          ? "Its conversation starts on this model."
          : "Each run starts a new thread on this model.";
  const canPick = !live || place !== "chat";
  const modelCheck =
    live && lastRun && !lastRun.matches && (!lastRun.ranOn || !sameChoice(lastRun.ranOn, lastRun.pinned))
      ? `The last run used ${lastRun.ranOn ? modelDisplayName(lastRun.ranOn, providers) : "another model"}, not ${modelDisplayName(lastRun.pinned, providers)}.${place === "chat" ? ` A routine in ${bot.name}'s chat runs on the chat's model.` : ""}`
      : null;
  const webhook =
    task?.schedule.type === "webhook" && draft.frequency === "webhook"
      ? {
          copy: () =>
            void act("run", "Couldn't copy the URL", async () => {
              await copyWebhookUrl(task);
              toast("Copied");
            }),
          signed: (task as Partial<RoutineTask>).webhook?.hasSecret === true,
        }
      : null;
  const status = view?.status;
  const running = status === "running" || task?.lastRunStatus === "running";
  const locked = offline || pending !== null;

  return (
    <section
      aria-label={task ? `Edit ${task.title}` : "New routine"}
      style={botTokens(bot.color)}
      className="flex min-h-0 flex-1 flex-col bg-surface-raised"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
        {narrow && (
          <button
            type="button"
            aria-label="Back to routines"
            onClick={onBack}
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        <Avatar shape={bot.shape} color={bot.color} material={bot.material} picture={bot.avatarImage} size={30} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display truncate text-[15px] leading-5 font-semibold">
            {task ? task.title : "New routine"}
          </h2>
          <p className="flex min-w-0 items-center gap-2 text-[12px] text-muted">
            <span className="truncate">{view ? view.ran : `For ${bot.name}`}</span>
            {task && !deleted && (
              <RoutineHealth taskId={task.id} title={task.title} now={now} zone={zone} className="shrink-0" />
            )}
          </p>
        </div>
        {task && !deleted && task.schedule.type !== "webhook" && (
          <button
            type="button"
            onClick={run}
            disabled={locked || running || !!task.blockedByPolicy}
            className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-3.5 text-[13px] hover:bg-active disabled:opacity-50 max-md:h-9"
          >
            <PlayIcon size={11} aria-hidden="true" className="kin-icon-solid" />
            {running || pending === "run" ? "Running…" : "Run now"}
          </button>
        )}
        {overlay && (
          <button
            type="button"
            aria-label="Close"
            onClick={onBack}
            className="-mr-1.5 grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover"
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        )}
      </header>

      {task && !deleted && (
        <div role="tablist" aria-label="Routine" className="flex shrink-0 gap-1 border-b border-line px-4">
          {TABS.map((name, index) => (
            <button
              key={name}
              id={`${ids}-tab-${name}`}
              type="button"
              role="tab"
              aria-selected={tab === name}
              aria-controls={`${ids}-panel`}
              tabIndex={tab === name ? 0 : -1}
              onClick={() => setTab(name)}
              onKeyDown={rovingKeys(index, TABS.length, (next) => setTab(TABS[next]))}
              className={clsx(
                "flex h-9 items-center gap-1.5 border-b-2 px-2 text-[13px] font-medium",
                tab === name ? "border-bot text-fg" : "border-transparent text-muted hover:text-fg",
              )}
            >
              {name === "setup" ? "Setup" : "History"}
              {name === "history" && (
                <span className="tabular text-[11.5px] text-muted">{task.runCount ?? 0} runs</span>
              )}
            </button>
          ))}
        </div>
      )}

      <div
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4"
        {...(task ? { id: `${ids}-panel`, role: "tabpanel", "aria-labelledby": `${ids}-tab-${tab}` } : {})}
      >
        {tab === "history" && task && !deleted ? (
          <RoutineRuns task={task} now={now} zone={zone} onOpen={(threadId) => selectThread(bot, threadId)} />
        ) : (
          <div className="flex flex-col gap-4">
            {failure && (
              <Banner tone="danger" title={failure.what} detail={failure.why}>
                {pending === null && <ActionButton onClick={failure.retry}>Try again</ActionButton>}
              </Banner>
            )}
            {deleted && pending !== "delete" ? (
              <Banner
                tone="warn"
                title="This routine was deleted on another device"
                detail="Your changes are still here. Save them as a new routine, or discard them."
              >
                <ActionButton onClick={save} disabled={locked}>
                  {pending === "save" ? "Saving…" : "Save as new"}
                </ActionButton>
                <ActionButton onClick={onClose}>Discard</ActionButton>
              </Banner>
            ) : (
              view &&
              !failure && (
                <StateBanner
                  view={view}
                  offline={offline}
                  locked={locked}
                  onRun={run}
                  onResume={() => pause(false)}
                  bot={bot}
                />
              )
            )}
            <RoutineSetup
              draft={draft}
              onChange={setDraft}
              errors={shown}
              bot={bot}
              choices={task && !deleted ? null : bots}
              onBot={(next) => {
                if (!bots.some((b) => b.slug === next)) return;
                setSlug(next);
                setChosen(next);
                setDraft({ ...draft, botSlug: next });
              }}
              now={now}
              zoneNote={zoneNote}
              where={where}
              model={{
                own: canPick,
                note: modelNote,
                shown: live ? model : chatModel,
                cheaper: canPick ? cheaper : null,
                check: modelCheck,
              }}
              webhook={webhook}
              notifications={bot.notifications !== false}
              disabled={locked}
            />
            {!deleted && (
              <RoutineSpend
                taskId={task?.id ?? null}
                title={task?.title ?? "This routine"}
                provider={(live ? model : chatModel)?.instanceId}
              />
            )}
          </div>
        )}
      </div>

      {(!deleted || pending === "delete") && (
        <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
          {task && !confirmDelete && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              disabled={locked}
              aria-label="Delete routine"
              title="Delete routine"
              className="grid size-9 place-items-center rounded-lg border border-line text-muted hover:bg-hover hover:text-danger-text disabled:opacity-50"
            >
              <TrashIcon size={15} aria-hidden="true" />
            </button>
          )}
          {task && confirmDelete && (
            <>
              <span className="text-[13px]">Delete this routine?</span>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="h-9 rounded-lg border border-line px-3 text-[13px] hover:bg-hover"
              >
                Keep it
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() =>
                  void act("delete", `Couldn't delete ${task.title}`, async () => {
                    await deleteRoutine(task);
                    setConfirmDelete(false);
                    toast(`${task.title} deleted`);
                    onDeleted();
                  })
                }
                className="h-9 rounded-lg bg-danger px-3 text-[13px] font-semibold text-white disabled:opacity-50"
              >
                {pending === "delete" ? "Deleting…" : "Delete routine"}
              </button>
            </>
          )}
          <span className="flex-1" />
          {tab === "setup" && !confirmDelete && (
            <>
              <button
                type="button"
                onClick={cancel}
                className="h-9 rounded-lg border border-line px-3.5 text-[13px] hover:bg-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={save}
                disabled={locked || (!!task && !dirty)}
                className="flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot disabled:opacity-50"
              >
                {pending !== "save" && <CheckIcon size={14} aria-hidden="true" />}
                {pending === "save" ? "Saving…" : task ? "Save routine" : "Create routine"}
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  );
}

function ActionButton({ onClick, children, disabled }: { onClick: () => void; children: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="h-[30px] rounded-lg bg-fill-2 px-3.5 text-[13px] hover:bg-active disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function Banner({
  tone,
  title,
  detail,
  children,
}: {
  tone: "danger" | "warn" | "plain";
  title: string;
  detail?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={clsx(
        "flex flex-col gap-1 rounded-xl border px-3 py-2.5",
        tone === "danger" && "border-danger bg-danger-bg",
        tone === "warn" && "border-warn bg-warn-bg",
        tone === "plain" && "border-line bg-fill-1",
      )}
    >
      <p
        className={clsx(
          "text-[13.5px] font-medium",
          tone === "danger" && "text-danger-text",
          tone === "warn" && "text-warn-text",
        )}
      >
        {title}
      </p>
      {detail && <p className="text-[12.5px] text-muted">{detail}</p>}
      {children && <div className="mt-1.5 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

/** What the routine's state asks of the person, beside the action that answers it. */
function StateBanner({
  view,
  offline,
  locked,
  onRun,
  onResume,
  bot,
}: {
  view: RoutineView;
  offline: boolean;
  locked: boolean;
  onRun: () => void;
  onResume: () => void;
  bot: Bot;
}) {
  const open = view.threadId ? () => selectThread(bot, view.threadId as string) : null;
  const webhook = view.task.schedule.type === "webhook";
  switch (view.status) {
    case "failed":
      return (
        <Banner tone="danger" title={`Couldn't run ${view.title}`} detail={view.reason ?? "The last run failed."}>
          {!webhook && (
            <ActionButton onClick={onRun} disabled={locked}>
              Try now
            </ActionButton>
          )}
          {open && <ActionButton onClick={open}>Open the run</ActionButton>}
        </Banner>
      );
    case "needs-you":
      return (
        <Banner
          tone="warn"
          title={view.ask === "question" ? "Waits for your answer" : "Waits for your approval"}
          detail="The run is on hold until you answer."
        >
          <ActionButton onClick={() => openNeeds()}>Review in Needs you</ActionButton>
        </Banner>
      );
    case "running":
      return (
        <Banner
          tone="plain"
          title="Running now"
          detail="Run now is off while it runs; the switch still pauses future runs."
        >
          {open && <ActionButton onClick={open}>Watch</ActionButton>}
        </Banner>
      );
    case "paused":
      return (
        <Banner
          tone="plain"
          title="Paused"
          detail={webhook ? "Webhook calls are ignored while it is paused." : "It won't run until you resume it."}
        >
          <ActionButton onClick={onResume} disabled={locked || offline}>
            Resume
          </ActionButton>
        </Banner>
      );
    case "blocked":
      return <Banner tone="warn" title="This routine can't run" detail={view.reason ?? undefined} />;
    default:
      return null;
  }
}
