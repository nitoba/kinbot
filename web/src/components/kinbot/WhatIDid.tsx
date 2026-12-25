// "What I did" (issue #64, board `18 · What I did`): the block at the end of a turn that did something. The turn's
// files, commands, pages, tools and messages, each checked against T3's events and the disk (lib/kinbot/whatIDid.ts), under
// the answer's last line. Collapsed with "Checked" when everything matches, open on its own when something needs a look,
// absent for a text-only turn and while the turn runs (the work log's rows show that). On a phone the block is a full-width
// row that opens a bottom sheet with 44 px rows. "This isn't right" asks what is wrong, and Redo sends the task again as a
// new turn in this chat, linked both ways (lib/kinbot/redo.ts).
import { clsx } from "clsx";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  HourglassIcon,
  ListChecksIcon,
  OctagonXIcon,
  ThumbsDownIcon,
  WifiOffIcon,
} from "../../icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { checkFiles, lastChecks, unreachable, type FileChecks } from "../../lib/kinbot/evidenceApi";
import { botTokens } from "../../lib/kinbot/botTokens";
import { isBotChat } from "../../lib/kinbot/chats";
import { sendRedo } from "../../lib/kinbot/redoSend";
import { parseRedo, taskOf } from "../../lib/kinbot/redo";
import { fromPerson } from "../../../../shared/turn.mts";
import { usePhone } from "../../lib/kinbot/usePhone";
import { buildBlock, pathsToCheck, type EvidenceRow, type Tone, type WhatIDidBlock } from "../../lib/kinbot/whatIDid";
import { queuedWork, useRuntimeWork } from "../../lib/runtimeApi";
import { sendMessage, threadClient, threadTarget, toast, useApp } from "../../store";
import type { Bot, Run, TurnItem } from "../../lib/types";
import { evidenceByRun, itemsByRun, latestTurn, type TurnEvidence } from "../../lib/kinbot/whatIDidPlace";
import { markOpened, openedBefore } from "../../lib/kinbot/whatIDidOpened";
import { Modal } from "../ui";
import { EvidenceRowView, RedoForm, clock, redoAnchor, scrollToTurn, turnAnchor } from "./WhatIDidParts";
import { ShimmerText } from "./Shimmer";
import { ChangeBot } from "./ChangeCard";
import { useWorkLog } from "./WorkLog";
import { t } from "../../lib/i18n";
import { useReserve } from "../../lib/kinbot/reserve";
import { asksPerson } from "../../lib/kinbot/reserveWaits";

const CAP = 3;
/** More things than this and the open block shows the first rows and "Show all N". */
const MANY = 12;

const BADGE_ICON: Record<Exclude<Tone, "checking">, typeof CircleCheckIcon> = {
  checked: CircleCheckIcon,
  look: CircleAlertIcon,
  unchecked: ClockIcon,
  stopped: OctagonXIcon,
  offline: WifiOffIcon,
  error: ClockIcon,
};

/** The block after the entry `entryId`, when that is where a turn's block goes. */
export function WhatIDid({
  entryId,
  bot,
  identity,
  threadId,
}: {
  entryId: string;
  bot: Bot;
  identity: Pick<Bot, "name" | "color">;
  threadId: string;
}) {
  const log = useWorkLog();
  const runId = log?.blocks.get(entryId);
  const turn = runId ? log?.turns.get(runId) : undefined;
  if (!log || !runId || !turn) return null;
  return (
    <TurnBlock
      key={runId}
      runId={runId}
      turn={turn}
      run={log.runs[runId]}
      items={log.items}
      redone={log.redone.get(runId)}
      latest={log.latest === runId}
      bot={bot}
      identity={identity}
      threadId={threadId}
    />
  );
}

/** In a room: the block under a member's reply, built from that member's own thread. Nothing while the thread isn't loaded. */
export function RoomBlock({
  member,
  runId,
}: {
  member: { slug: string; threadId?: string | null };
  runId: string | null | undefined;
}) {
  const bot = useApp((state) => state.bots[member.slug]);
  const data = useApp((state) => (member.threadId ? state.threadData[member.threadId] : undefined));
  const items = useMemo(() => (data ? Object.values(data.items) : []), [data]);
  const runs = useMemo(() => (data ? Object.values(data.runs) : []), [data]);
  if (!bot || !member.threadId || !runId || !data?.loaded) return null;
  return <RoomWhatIDid bot={bot} threadId={member.threadId} runId={runId} items={items} runs={runs} />;
}

/** A room's block: one per bot and reply, from the member's own thread, read-only (a redo in a room is a room message). */
export function RoomWhatIDid({
  bot,
  threadId,
  runId,
  items,
  runs,
}: {
  bot: Bot;
  threadId: string;
  runId: string;
  items: readonly TurnItem[];
  runs: readonly Run[];
}) {
  const run = runs.find((entry) => entry.id === runId);
  const grouped = useMemo(() => itemsByRun(items), [items]);
  const turn = useMemo(
    () => (run ? evidenceByRun([run], grouped, { workspaceRoot: bot.workspaceRoot }).get(runId) : undefined),
    [run, grouped, runId, bot.workspaceRoot],
  );
  // The latest of this member's turns that did something: older replies in the room never open by themselves.
  const latest = useMemo(
    () => latestTurn(evidenceByRun(runs, grouped, { workspaceRoot: bot.workspaceRoot }), grouped) === runId,
    [runs, grouped, bot.workspaceRoot, runId],
  );
  if (!turn) return null;
  return (
    <TurnBlock
      runId={runId}
      turn={turn}
      run={run}
      items={items}
      redone={undefined}
      latest={latest}
      bot={bot}
      identity={bot}
      threadId={threadId}
      room
    />
  );
}

/** The disk check for one turn: asked once the turn has ended, again when the block is opened and the answer is old. */
function useFileChecks(slug: string, paths: readonly string[], bases: readonly string[], skip: boolean, open: boolean) {
  const [state, setState] = useState<{ checks: FileChecks | null; failed: "offline" | "error" | null }>(() => ({
    checks: lastChecks(slug, paths, bases),
    failed: null,
  }));
  const refresh = useCallback(() => {
    if (skip || paths.length === 0) return undefined;
    let live = true;
    checkFiles(slug, paths, bases)
      .then((checks) => live && setState({ checks, failed: null }))
      .catch(
        (reason: unknown) =>
          live && setState((now) => ({ checks: now.checks, failed: unreachable(reason) ? "offline" : "error" })),
      );
    return () => {
      live = false;
    };
  }, [slug, paths, bases, skip]);
  useEffect(() => refresh(), [refresh]);
  // A block opened a minute later is checked again (the answer is reused only while it is fresh).
  useEffect(() => (open ? refresh() : undefined), [open, refresh]);
  return state;
}

function TurnBlock({
  runId,
  turn,
  run,
  items,
  redone,
  latest,
  bot,
  identity,
  threadId,
  room = false,
}: {
  runId: string;
  turn: TurnEvidence;
  run: Run | undefined;
  items: readonly TurnItem[];
  redone: { runId: string | null; itemId: string; at: string } | undefined;
  /** The conversation's last turn that did something: only its block may open by itself. */
  latest: boolean;
  bot: Bot;
  identity: Pick<Bot, "name" | "color">;
  threadId: string;
  /** In a room: "Atlas did 3 things", and nothing that sends a message (Redo, Ask). */
  room?: boolean;
}) {
  const phone = usePhone();
  const name = identity.name || bot.name;
  const offlineStore = useApp((state) => state.offline || state.threadData[threadId]?.stale === true);
  const environmentId = threadTarget(threadId).environmentId;
  const machine = useApp((state) =>
    environmentId
      ? (state.machines?.find((m) => m.environmentId === environmentId)?.label ?? t("didUi.otherMachine"))
      : null,
  );
  const paths = useMemo(() => pathsToCheck(turn.evidence, turn.answer), [turn]);
  const [open, setOpen] = useState(false);
  const { checks, failed } = useFileChecks(bot.slug, paths, turn.evidence.bases, !!machine || offlineStore, open);
  // (#423) A half its AI plan stopped wasn't stopped by anybody: it goes on in another run, or waits.
  const plan = useReserve((state) => {
    const here = state.view?.threads[threadId];
    if (!here || !run) return undefined;
    const last = here.events.at(-1);
    if (last?.kind === "expired" && last.runId === run.id) return "asks" as const;
    if (here.waiting?.runId === run.id) return asksPerson(here.waiting) ? ("asks" as const) : ("waits" as const);
    return here.events.some(
      (event) => "runId" in event && event.runId === run.id && !["cancelled", "expired"].includes(event.kind),
    )
      ? ("went" as const)
      : undefined;
  });
  const block = useMemo(
    () =>
      buildBlock({
        ...(plan ? { plan } : {}),
        evidence: turn.evidence,
        answer: turn.answer,
        run,
        botName: name,
        checks: paths.length === 0 ? new Map() : (checks?.files ?? null),
        machine,
        offline: offlineStore || failed === "offline",
        checkFailed: failed === "error",
      }),
    [plan, turn, run, name, paths, checks, machine, offlineStore, failed],
  );
  // It opens by itself once per run on this device, and only for the latest turn, when the check finds something; the
  // person's own opening or closing is never undone. An old turn never opens again on a visit or a reload.
  const touched = useRef(false);
  useEffect(() => {
    // On a phone the sheet would cover the chat: the badge says it, and the person opens it.
    if (block?.opensItself && latest && !phone && !touched.current && !openedBefore(runId)) {
      markOpened(runId);
      setOpen(true);
    }
  }, [block?.opensItself, latest, phone, runId]);
  const [form, setForm] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const press = useRef(0);

  const redo = async (note: string) => {
    if (!block || sending) return;
    setSending(note || "quick");
    setError(null);
    try {
      const id = await sendRedo(
        bot,
        threadId,
        {
          ref: { runId, at: run?.startedAt ?? run?.requestedAt ?? new Date().toISOString() },
          task: taskOf(run ?? { id: runId }, items),
          note,
          flagged: block.flagged,
        },
        `${++press.current}`,
      );
      setSentId(id);
      setForm(false);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : t("didUi.sendFailed");
      setError(message);
      if (!form) toast(t("didUi.redoFailed", { message }));
    } finally {
      setSending(null);
    }
  };
  // One question per row: a second press (a double click) sends nothing, and the first goes with an id of its own.
  const asked = useRef(new Map<string, string>());
  const ask = (row: EvidenceRow) => {
    if (asked.current.has(row.id)) return;
    const id = crypto.randomUUID();
    asked.current.set(row.id, id);
    void sendMessage(bot.slug, t("didUi.whereIs", { label: row.label }), [], threadId, id).catch((reason: unknown) => {
      asked.current.delete(row.id); // nothing went: the next press is a fresh try
      toast(reason instanceof Error ? reason.message : t("words.sendThatFailed"));
    });
  };
  // "Redone below ↓" brings the new turn into view the first time it exists after this press.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!sentId || !redone || scrolled.current) return;
    scrolled.current = true;
    window.requestAnimationFrame(() =>
      scrollToTurn(redone.runId ? turnAnchor(redone.runId) : redoAnchor(redone.itemId)),
    );
  }, [sentId, redone]);

  if (!block) return null;
  const quick = room ? undefined : () => void redo("");
  const asker = room ? undefined : ask;
  const body = (
    <BlockBody
      block={block}
      big={false}
      botName={name}
      checkedAt={checks?.checkedAt ?? null}
      redone={redone}
      onAsk={asker}
      onRedo={quick}
      form={form}
      onForm={setForm}
      sending={sending !== null}
      error={error}
      onSend={(note) => void redo(note)}
    />
  );
  return (
    <ChangeBot.Provider value={{ slug: bot.slug, name }}>
      <div
        className="kin-did fade-up"
        style={botTokens(identity.color)}
        data-tone={block.tone}
        data-open={open && !phone ? "" : undefined}
      >
        <div className={clsx("kin-did-card", !phone && "kin-did-indent")}>
          <Header
            block={block}
            room={room ? name : null}
            open={open}
            onToggle={() => {
              touched.current = true;
              markOpened(runId);
              setOpen((value) => !value);
            }}
          />
          {!phone && <Fold open={open}>{body}</Fold>}
        </div>
        {phone && open && (
          <Modal bare onClose={() => setOpen(false)} label={t("didUi.title")} className="kin-did-sheet w-[560px]">
            <div className="kin-did-sheet-body" style={botTokens(identity.color)}>
              <SheetHead block={block} />
              <BlockBody
                block={block}
                big
                botName={name}
                checkedAt={checks?.checkedAt ?? null}
                redone={redone}
                onAsk={asker}
                onRedo={quick}
                form={form}
                onForm={setForm}
                sending={sending !== null}
                error={error}
                onSend={(note) => void redo(note)}
              />
            </div>
          </Modal>
        )}
        <QueuedRedo bot={bot} name={name} threadId={threadId} runId={runId} />
      </div>
    </ChangeBot.Provider>
  );
}

/** The row that always shows: the icon, "What I did", the count in words, the badge. */
function Header({
  block,
  room,
  open,
  onToggle,
}: {
  block: WhatIDidBlock;
  /** The bot's name in a room: "Atlas did 3 things". */ room: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  if (block.tone === "checking")
    return (
      <div className="kin-did-head kin-did-checking" role="status">
        <ListChecksIcon size={18} aria-hidden="true" className="kin-did-head-icon" />
        <ShimmerText>{t("didUi.checking")}</ShimmerText>
      </div>
    );
  const Icon = BADGE_ICON[block.tone];
  return (
    <button type="button" className="kin-did-head" aria-expanded={open} onClick={onToggle}>
      <ListChecksIcon size={18} aria-hidden="true" className="kin-did-head-icon" />
      <span className="kin-did-words">
        <span className="kin-did-title">
          {room ? t("did.didThings", { room, count: block.total }) : t("didUi.title")}
        </span>
        <span className="kin-did-summary">{room && block.tone !== "stopped" ? block.parts : block.summary}</span>
      </span>
      <span className="kin-did-badge" data-tone={block.tone} key={block.badge}>
        <Icon size={13} aria-hidden="true" /> {block.badge}
      </span>
      <ChevronDownIcon size={16} aria-hidden="true" className="kin-did-caret" />
    </button>
  );
}

function SheetHead({ block }: { block: WhatIDidBlock }) {
  const Icon = block.tone === "checking" ? CircleCheckIcon : BADGE_ICON[block.tone];
  return (
    <div className="kin-did-sheet-head">
      <ListChecksIcon size={18} aria-hidden="true" className="kin-did-head-icon" />
      <h2 className="kin-did-sheet-title">{t("didUi.title")}</h2>
      {block.badge && (
        <span className="kin-did-badge" data-tone={block.tone}>
          <Icon size={13} aria-hidden="true" /> {block.badge}
        </span>
      )}
    </div>
  );
}

/** Height animates to fit (240 ms); the content stays out of the tab order while it is shut. */
function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div className="kin-did-fold" data-open={open ? "" : undefined} inert={!open}>
      <div className="kin-did-fold-inner">{children}</div>
    </div>
  );
}

function BlockBody({
  block,
  big,
  botName,
  checkedAt,
  redone,
  onAsk,
  onRedo,
  form,
  onForm,
  sending,
  error,
  onSend,
}: {
  block: WhatIDidBlock;
  big: boolean;
  botName: string;
  checkedAt: number | null;
  redone: { runId: string | null; itemId: string; at: string } | undefined;
  /** Absent in a room: nothing there sends a message. */
  onAsk: ((row: EvidenceRow) => void) | undefined;
  onRedo: (() => void) | undefined;
  form: boolean;
  onForm: (open: boolean) => void;
  sending: boolean;
  error: string | null;
  onSend: (note: string) => void;
}) {
  const many = block.total > MANY;
  const [all, setAll] = useState(false);
  // A row that needs a look is never hidden by "Show all".
  const shown = (group: WhatIDidBlock["groups"][number], before: number) => {
    if (!many || all) return group.rows;
    return group.rows.filter((row, at) => before + at < CAP || row.status === "warn" || row.status === "fail");
  };
  const single = block.groups.length === 1 && block.total === 1;
  const visible = block.groups.map((group, at) =>
    shown(
      group,
      block.groups.slice(0, at).reduce((n, g) => n + g.rows.length, 0),
    ),
  );
  const starts = visible.map((_, at) => visible.slice(0, at).reduce((n, list) => n + list.length, 0));
  return (
    <div className="kin-did-body">
      {block.groups.map((group, groupAt) => {
        const rows = visible[groupAt]!;
        if (rows.length === 0) return null;
        return (
          <section key={group.key} className="kin-did-group" aria-label={group.title}>
            {!single && (
              <h3 className="kin-did-group-title">
                {group.title}
                {many && group.key === "files" ? ` · ${group.rows.length}` : ""}
              </h3>
            )}
            <ul className="kin-did-rows">
              {rows.map((row, rowAt) => (
                <EvidenceRowView
                  key={row.id}
                  row={row}
                  index={starts[groupAt]! + rowAt}
                  big={big}
                  botName={botName}
                  onAsk={onAsk}
                  onRedo={onRedo}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {many && (
        <button type="button" className="kin-did-more" onClick={() => setAll((value) => !value)}>
          {all ? t("memCards.showFewer") : t("didUi.showAll", { total: block.total })}{" "}
          <ChevronDownIcon size={13} aria-hidden="true" className={clsx(all && "rotate-180")} />
        </button>
      )}
      {form && (
        <RedoForm
          botName={botName}
          busy={sending}
          error={error}
          initial=""
          onRedo={onSend}
          onCancel={() => onForm(false)}
        />
      )}
      <div className="kin-did-foot">
        <span className="kin-did-checked">
          {block.tone === "offline"
            ? t("didUi.whenBack")
            : block.tone === "error"
              ? t("didUi.notNow")
              : checkedAt
                ? t("didUi.checkedFiles", { time: clock(new Date(checkedAt).toISOString()) })
                : t("didUi.checkedLog")}
        </span>
        {redone && (
          <button
            type="button"
            className="kin-did-redone"
            onClick={() => scrollToTurn(redone.runId ? turnAnchor(redone.runId) : redoAnchor(redone.itemId))}
          >
            {t("didUi.redoneBelow")}
          </button>
        )}
        {onRedo && big && !form && block.looks > 0 && (
          <button type="button" className="kin-did-secondary kin-did-wide" onClick={onRedo} disabled={sending}>
            {t("words.redo")}
          </button>
        )}
        {onRedo && !form && (
          <button
            type="button"
            className={clsx("kin-did-secondary", big && "kin-did-wide")}
            onClick={() => onForm(true)}
          >
            <ThumbsDownIcon size={14} aria-hidden="true" /> {t("didUi.notRight")}
          </button>
        )}
      </div>
    </div>
  );
}

/** "Redo is queued. It runs after Atlas finishes “Compare VPS providers”." with Cancel, while T3 holds the redo in line. */
function QueuedRedo({ bot, name, threadId, runId }: { bot: Bot; name: string; threadId: string; runId: string }) {
  const work = useRuntimeWork(threadId);
  const threads = useApp((state) => state.threads);
  // Found by what the queued message carries, so a reload or another device shows it too.
  const queued = queuedWork(work).find(
    (entry) => entry.message && fromPerson(entry.message) && parseRedo(entry.message.text ?? "").redo?.runId === runId,
  );
  const busy = useMemo(
    () =>
      Object.entries(threads).find(
        ([id, thread]) =>
          id !== threadId &&
          isBotChat(bot, thread) &&
          ["preparing", "queued", "starting", "running"].includes(thread.activityRunStatus ?? thread.status ?? "idle"),
      )?.[1],
    [threads, threadId, bot],
  );
  const [cancelling, setCancelling] = useState(false);
  if (!queued) return null;
  const cancel = async () => {
    setCancelling(true);
    try {
      await threadClient(threadId).dispatch({
        type: "queued-run.cancel",
        threadId: threadTarget(threadId).threadId,
        runId: queued.run.id,
      });
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : t("didUi.cancelFailed"));
    } finally {
      setCancelling(false);
    }
  };
  return (
    <div className="kin-did-queued kin-did-indent" role="status">
      <HourglassIcon size={14} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {t("didUi.queued", { name, what: busy?.title ? `“${busy.title}”` : t("didUi.thisStep") })}
      </span>
      <button type="button" className="kin-did-secondary" disabled={cancelling} onClick={() => void cancel()}>
        {t("words.cancel")}
      </button>
    </div>
  );
}

/** Where the person's redo sits in the transcript: "You marked this as not right at 10:47 · Redone below ↓". */
export function RedoMark({
  itemId,
  at,
  note,
  runId,
}: {
  itemId: string;
  at: string;
  note: string;
  runId: string | null;
}) {
  return (
    <div className="kin-did-mark-row" id={redoAnchor(itemId)} title={note || undefined}>
      <span className="kin-did-mark-text">{t("didUi.marked", { time: clock(at) })}</span>
      {runId && (
        <button type="button" className="kin-did-redone" onClick={() => scrollToTurn(turnAnchor(runId))}>
          {t("didUi.redoneBelow")}
        </button>
      )}
    </div>
  );
}
