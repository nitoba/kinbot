// A private conversation, for a person (boards "46 · Membro · A sós" and "46 · A sós · estados"): the owner's bot conversation laid out
// for a person, with the banner "Conversa a sós. Nem os admins da Empresa veem o que vocês falam aqui." inside the conversation's
// own column. A pane on the left lists the person's conversations with the bot; the column has the messages, what the bot asks to
// remember (a card that is the person's yes or no), what it waits on, and a composer, which is a card of its own when the
// conversation is closed (an admin turned it off) or a limit was reached. Nothing here asks T3: it is the gateway's reduced view.
import { OthersReserve } from "../ReserveCard"; // (#423)
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { ChevronLeftIcon, LockIcon, PlusIcon, SendIcon, SquareIcon, TrashIcon } from "../../../icons";
import { PausableFace } from "../PauseCard";
import { DateSep } from "../../Cards";
import { IconButton, Pill, Spinner } from "../../ui";
import { fmt, t } from "../../../lib/i18n";
import { startsDay, useLocalCalendar } from "../../../lib/messageTime";
import { fitField } from "../composer/ComposerShell";
import { clearRoomDraft, readRoomDraft, flushRoomDraft, saveRoomDraft } from "../../../lib/roomDrafts";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import { permissionsOf } from "../../../lib/kinbot/people/model";
import { useMembership } from "../../../lib/kinbot/people/personStore";
import {
  PrivateApiError,
  chatsWith,
  decideMemory,
  deletePrivate,
  firstSlug,
  groupChats,
  hideMemory,
  loadPrivateChat,
  limitDates,
  organizationOf,
  renamePrivate,
  sendPrivate,
  startPrivateChat,
  stopPrivate,
  usePrivate,
  viewPrivate,
  type PendingMemoryView,
  type PrivateChatSummary,
  type PrivateChatView,
  type PrivateClosed,
} from "../../../lib/kinbot/people/privateChats";
import { fetchPrivateRequests } from "../../../lib/kinbot/people/privateChats";
import type { RoomRequestView } from "../../../lib/kinbot/people/roomRequests";
import type { MemberView, RoomView } from "../../../lib/rooms";
import { openSettings, selectRoom, toast, useApp } from "../../../store";
import { followPrivateChat, refreshPerson } from "../../../store/personSlice";
import { BoneRows, Empty } from "../finish";
import { RoomUserMessage } from "../RoomUserMessage";
import { NotFoundPage } from "./PersonPages";
import { RoomReceipt, RoomReceiptEnd, type RoomAsk } from "../AppReceipt";
import { Answering, Reply, Request, Skipped, busyIn, personRows, receiptMember, saidIn } from "./PersonRoom";

const NONE: RoomRequestView[] = [];
const clockOf = (at: string | null) => {
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) ? fmt.date(date, "time") : "";
};

export function PrivateChat({ id, narrow, onBack }: { id: string; narrow: boolean; onBack?: () => void }) {
  useLocalCalendar();
  const slug = firstSlug(id);
  const real = !slug;
  const chat = usePrivate((state) => (state.chatId === id ? state.chat : null));
  const hidden = usePrivate((state) => state.chatId === id && state.hidden);
  const failed = usePrivate((state) => state.chatId === id && state.failed);
  const offlineSince = usePrivate((state) => (state.chatId === id ? state.offlineSince : null));
  const requests = usePrivate((state) => (state.chatId === id ? state.requests : NONE));

  // The live channel is open while the conversation is looked at: it keeps the messages and what the bot waits on.
  useEffect(() => (real ? followPrivateChat() : undefined), [real]);
  // A person who lost the right to be here finds out from the session, not from an empty page.
  useEffect(() => {
    if (hidden) void refreshPerson();
  }, [hidden]);

  if (slug) return <FirstTime slug={slug} narrow={narrow} {...(onBack ? { onBack } : {})} />;
  if (hidden) return <NotFoundPage narrow={narrow} {...(onBack ? { onBack } : {})} />;
  if (failed)
    return (
      <section className="private-chat private-solo" aria-label={t("private.error.title")}>
        <Empty
          mood="surprised"
          title={t("private.error.title")}
          action={
            <Pill
              onClick={() => {
                viewPrivate(id);
              }}
            >
              {t("private.error.retry")}
            </Pill>
          }
        >
          {t("private.error.text")}
        </Empty>
      </section>
    );
  if (!chat)
    return (
      <section
        className="private-chat private-solo"
        aria-busy="true"
        aria-label={t("private.loading")}
        data-testid="private-loading"
      >
        <div className="private-skeleton">
          <BoneRows rows={3} />
        </div>
      </section>
    );
  return (
    <Conversation
      chat={chat}
      requests={requests}
      narrow={narrow}
      offlineSince={offlineSince}
      {...(onBack ? { onBack } : {})}
    />
  );
}

// ---------- the first time with a bot ----------

function FirstTime({ slug, narrow, onBack }: { slug: string; narrow: boolean; onBack?: () => void }) {
  const orgId = useOrganizations((state) => state.current);
  const home = usePrivate((state) => state.home);
  const bot = organizationOf(home, orgId)?.bots.find((one) => one.slug === slug) ?? null;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!home) return <section className="private-chat private-solo" aria-busy="true" data-testid="private-loading" />;
  // A bot that isn't there for them (not shared, not in their rooms, turned off) is "not found": nothing says it exists.
  if (!bot || !orgId) return <NotFoundPage narrow={narrow} {...(onBack ? { onBack } : {})} />;
  const start = async (words?: string) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const made = await startPrivateChat(orgId, slug);
      selectRoom(made.id);
      if (words) await sendPrivate(made.id, words).catch(() => {});
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="private-chat private-solo"
      aria-label={t("private.first.title", { bot: bot.name })}
      data-testid="private-first"
    >
      {onBack && (
        <IconButton onClick={onBack} className="chat-back private-back" aria-label={t("words.back")}>
          <ChevronLeftIcon size={24} />
        </IconButton>
      )}
      <div className="private-first-card">
        <PausableFace slug={bot.slug} shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={72} />
        <h1>{t("private.first.title", { bot: bot.name })}</h1>
        <p>{t("private.first.text")}</p>
        <div className="private-suggestions">
          {[t("private.first.suggestion.1"), t("private.first.suggestion.2")].map((words) => (
            <button key={words} type="button" disabled={busy} onClick={() => void start(words)}>
              {words}
            </button>
          ))}
        </div>
        <Pill loading={busy} disabled={busy} onClick={() => void start()}>
          {t("private.first.start")}
        </Pill>
        {failed && (
          <p role="alert" className="private-error">
            {t("private.sendFailed")}
          </p>
        )}
      </div>
    </section>
  );
}

// ---------- a conversation ----------

function Conversation({
  chat,
  requests,
  narrow,
  offlineSince,
  onBack,
}: {
  chat: PrivateChatView;
  requests: RoomRequestView[];
  narrow: boolean;
  offlineSince: string | null;
  onBack?: () => void;
}) {
  const membership = useMembership();
  // A custom role's cards are what the gateway says it may do; only a visitor's open requests are hidden by the role.
  const role = membership && membership.roleName === undefined ? membership.role : null;
  const orgId = useOrganizations((state) => state.current);
  const home = usePrivate((state) => state.home);
  const org = membership?.name ?? "";
  const bot = chat.members.find((member) => member.slug === chat.slug) ?? chat.members[0];
  const summaries = chatsWith(organizationOf(home, orgId)?.chats ?? [], chat.slug);
  const [limit, setLimit] = useState<PrivateLimit | null>(null);
  const [asking, setAsking] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const rows = useMemo(() => personRows(chat as unknown as RoomView, requests, role), [chat, requests, role]);
  const last = rows.at(-1)?.id;
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box && stick.current) box.scrollTop = box.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the newest row, which the effect does not read
  }, [last, chat.memory.length]);
  // An approval answered here or by an admin is told by the channel; without one the list is read again.
  const reload = () => void fetchPrivateRequests(chat.id).then((list) => usePrivate.setState({ requests: list }));
  const running = chat.turns.some((turn) => turn.status === "running" || turn.status === "queued");
  const title = chat.name.trim() || t("private.title.untitled");
  const writer = !!membership && !!permissionsOf(membership).bots.private;
  const said = useMemo(() => saidIn(rows), [rows]);
  const ask: RoomAsk = writer && !chat.closed ? { now: true, send: (text) => sendPrivate(chat.id, text) } : null;

  return (
    <section
      className="people-room private-chat"
      aria-label={t("private.list.label", { name: bot?.name ?? "" })}
      data-private-chat={chat.id}
      data-closed={chat.closed?.why ?? undefined}
    >
      {!narrow && <Pane chat={chat} bot={bot ?? null} summaries={summaries} />}
      <div className="private-col">
        <header className="people-room-head chat-header">
          {onBack && (
            <IconButton onClick={onBack} className="chat-back -ml-2" aria-label={t("words.back")}>
              <ChevronLeftIcon size={24} />
            </IconButton>
          )}
          <h1>
            <span className="truncate font-display font-semibold">{bot?.name ?? chat.slug}</span>
            <span className="text-muted">/</span>
            <span className="truncate text-[13px] text-muted">{title}</span>
          </h1>
          <span className="private-pill" title={t("private.only")}>
            <LockIcon size={12} aria-hidden="true" />
            <span>{t("private.pill")}</span>
          </span>
          {narrow && (
            <IconButton
              aria-label={t("private.list.label", { name: bot?.name ?? "" })}
              onClick={() => setListOpen((now) => !now)}
            >
              <PlusIcon size={18} />
            </IconButton>
          )}
          <IconButton aria-label={t("private.delete")} title={t("private.delete")} onClick={() => setAsking(true)}>
            <TrashIcon size={17} />
          </IconButton>
        </header>
        {narrow && listOpen && <Pane chat={chat} bot={bot ?? null} summaries={summaries} inline />}
        {asking && <Confirm chat={chat} onClose={() => setAsking(false)} />}
        <div
          ref={scroller}
          className="people-room-scroll scroll-thin"
          onScroll={(event) => {
            const box = event.currentTarget;
            stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
          }}
        >
          <div className="people-room-flow private-flow">
            <div className="private-banner" data-testid="private-banner" role="note">
              <LockIcon size={14} aria-hidden="true" />
              <span>{t("private.banner", { org })}</span>
            </div>
            {rows.length === 0 && (
              <Empty mood="happy" title={t("private.first.title", { bot: bot?.name ?? chat.slug })}>
                {t("private.first.text")}
              </Empty>
            )}
            {rows.map((row, index) => (
              <Fragment key={row.id}>
                {startsDay(row.at, rows[index - 1]?.at) && <DateSep at={row.at} />}
                {row.kind === "user" && <RoomUserMessage turn={row.turn} roomId={chat.id} />}
                {row.kind === "reply" && <Reply row={row} />}
                {row.kind === "reply" && row.reply.status !== "working" && (
                  <RoomReceipt roomId={chat.id} member={receiptMember(row)} at={row.at} replies={said} ask={ask} />
                )}
                {row.kind === "answering" && <Answering members={row.members as MemberView[]} />}
                {row.kind === "skipped" && <Skipped bots={row.bots} />}
                {row.kind === "request" && <Request card={row.card} owner={null} scope="private" onAnswered={reload} />}
              </Fragment>
            ))}
            <RoomReceiptEnd roomId={chat.id} members={bot ? [bot] : []} replies={said} busy={busyIn(rows)} ask={ask} />
            {chat.memory.map((memory) => (
              <MemoryCard key={memory.id} chatId={chat.id} memory={memory} org={org} />
            ))}
          </div>
        </div>
        {offlineSince && (
          <p className="private-offline" role="status" data-testid="private-offline">
            {t("private.offline", { time: clockOf(offlineSince) })}
          </p>
        )}
        {chat.closed ? (
          <ClosedCard closed={chat.closed} chat={chat} botName={bot?.name ?? chat.slug} />
        ) : limit ? (
          <LimitCard limit={limit} org={org} onRetry={() => setLimit(null)} />
        ) : writer ? (
          <>
            <OthersReserve members={chat.members} />
            <PrivateComposer chat={chat} botName={bot?.name ?? chat.slug} running={running} onLimit={setLimit} />
          </>
        ) : null}
      </div>
    </section>
  );
}

// ---------- the pane: the bot, and the conversations with it ----------

function Pane({
  chat,
  bot,
  summaries,
  inline = false,
}: {
  chat: PrivateChatView;
  bot: PrivateChatView["members"][number] | null;
  summaries: PrivateChatSummary[];
  inline?: boolean;
}) {
  const orgId = useOrganizations((state) => state.current);
  const groups = groupChats(summaries);
  const fresh = async () => {
    if (!orgId) return;
    try {
      const made = await startPrivateChat(orgId, chat.slug);
      selectRoom(made.id);
    } catch {
      /* the list stays as it was */
    }
  };
  return (
    <aside
      className="private-pane"
      data-inline={inline || undefined}
      aria-label={t("private.list.label", { name: bot?.name ?? "" })}
    >
      <div className="private-hero">
        {bot && (
          <PausableFace slug={bot.slug} shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={44} />
        )}
        <div>
          <b>{bot?.name ?? chat.slug}</b>
          <span>
            <LockIcon size={11} aria-hidden="true" /> {t("private.only")}
          </span>
        </div>
      </div>
      <Pill variant="soft" onClick={() => void fresh()}>
        <PlusIcon size={14} aria-hidden="true" /> {t("private.new")}
      </Pill>
      <div className="private-list scroll-thin">
        <PaneGroup label={t("private.list.today")} list={groups.today} current={chat.id} />
        <PaneGroup label={t("private.list.week")} list={groups.week} current={chat.id} />
        <PaneGroup label={t("private.list.older")} list={groups.older} current={chat.id} />
        {summaries.length === 0 && <p className="private-quiet">{t("private.list.empty")}</p>}
      </div>
      <p className="private-memory-foot">{t("private.memoryFooter")}</p>
    </aside>
  );
}

function PaneGroup({ label, list, current }: { label: string; list: PrivateChatSummary[]; current: string }) {
  if (list.length === 0) return null;
  return (
    <div className="private-group">
      <h3>{label}</h3>
      {list.map((one) => (
        <button
          key={one.id}
          type="button"
          className="private-chat-row"
          aria-current={one.id === current ? "page" : undefined}
          onClick={() => selectRoom(one.id)}
        >
          <span className="truncate">{one.title.trim() || t("private.title.untitled")}</span>
          {one.running && <i className="private-running" aria-label={t("private.row.running")} />}
        </button>
      ))}
    </div>
  );
}

function Confirm({ chat, onClose }: { chat: PrivateChatView; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(chat.name);
  return (
    <div className="private-confirm" role="alertdialog" aria-label={t("private.delete.title")}>
      <b>{t("private.delete.title")}</b>
      <span>{t("private.delete.text")}</span>
      <input
        aria-label={t("private.rename")}
        value={name}
        maxLength={80}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => name.trim() !== chat.name && void renamePrivate(chat.id, name).catch(() => {})}
      />
      <span className="private-confirm-actions">
        <Pill
          loading={busy}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await deletePrivate(chat.id);
              selectRoom(null);
              useApp.setState({ page: "home" });
            } catch (error) {
              toast(error instanceof Error ? error.message : t("words.deleteFailed"));
              setBusy(false);
            }
          }}
        >
          {t("private.delete.confirm")}
        </Pill>
        <Pill variant="soft" disabled={busy} onClick={onClose}>
          {t("private.delete.cancel")}
        </Pill>
      </span>
    </div>
  );
}

// ---------- what the bot asks to keep ----------

/** "Guardar isto para a Empresa?" The person's yes or no; undecided is not kept (the gateway keeps it a week, then forgets it). */
function MemoryCard({ chatId, memory, org }: { chatId: string; memory: PendingMemoryView; org: string }) {
  const [busy, setBusy] = useState<"keep" | "decline" | null>(null);
  const [failed, setFailed] = useState(false);
  const decide = async (keep: boolean) => {
    if (busy) return;
    setBusy(keep ? "keep" : "decline");
    setFailed(false);
    try {
      await decideMemory(chatId, memory.id, keep);
      hideMemory(memory.id);
    } catch (error) {
      if (error instanceof PrivateApiError && error.status === 404) void loadPrivateChat(chatId, true);
      else setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      className="people-approval private-memory"
      role="group"
      aria-label={t("private.memory.title", { org })}
      data-testid="memory-card"
    >
      <LockIcon size={16} aria-hidden="true" />
      <span>
        <b>{t("private.memory.title", { org })}</b>
        <i>{t("private.memory.text", { text: memory.text })}</i>
        {memory.everyBot && <i>{t("private.memory.everyBot", { org })}</i>}
        {failed && (
          <i role="alert" className="text-danger">
            {t("private.memory.failed")}
          </i>
        )}
        <span className="mt-2 flex gap-2">
          <Pill loading={busy === "keep"} disabled={busy !== null} onClick={() => void decide(true)}>
            {t("private.memory.keep")}
          </Pill>
          <Pill variant="soft" loading={busy === "decline"} disabled={busy !== null} onClick={() => void decide(false)}>
            {t("private.memory.decline")}
          </Pill>
        </span>
      </span>
    </div>
  );
}

// ---------- when it can't take a message ----------

function ClosedCard({ closed, chat, botName }: { closed: PrivateClosed; chat: PrivateChatView; botName: string }) {
  const rooms = useApp((state) => state.rooms);
  // The room the person can use instead: one of theirs that has this bot.
  const room = Object.values(rooms).find((one) => one.members.some((member) => member.slug === chat.slug)) ?? null;
  const title =
    closed.why === "off"
      ? closed.off.by
        ? t("private.off.title", { admin: closed.off.by })
        : t("private.off.titleNoName")
      : t(`private.closed.${closed.why}.title` as "private.closed.no-room.title", { bot: botName });
  const text =
    closed.why === "off"
      ? room
        ? t("private.off.text", { bot: botName, room: room.name })
        : t("private.off.textNoRoom")
      : t(`private.closed.${closed.why}.text` as "private.closed.no-room.text");
  return (
    <div className="private-closed" role="status" data-testid="private-closed" data-why={closed.why}>
      <LockIcon size={18} aria-hidden="true" />
      <span>
        <b>{title}</b>
        <i>{text}</i>
      </span>
      {closed.why === "off" && room && (
        <Pill variant="soft" onClick={() => selectRoom(room.id)}>
          {t("private.off.openRoom", { room: room.name })}
        </Pill>
      )}
    </div>
  );
}

/** What a 429 `spend-limit` said: whose limit held the message (or that it couldn't be checked), and when the month turns, where. */
type PrivateLimit = { reason: string; resetsAt: string; zone?: string };

function LimitCard({ limit, org, onRetry }: { limit: PrivateLimit; org: string; onRetry: () => void }) {
  // Not a limit: the gateway couldn't read the spend just now, so nothing ran. Nothing to wait for but a few minutes.
  if (limit.reason === "not-checked")
    return (
      <div className="private-closed" role="status" data-testid="private-limit" data-limit="not-checked">
        <LockIcon size={18} aria-hidden="true" />
        <span>
          <b>{t("private.limit.notChecked")}</b>
          <i>{t("private.limit.notCheckedText")}</i>
        </span>
        <Pill variant="soft" onClick={onRetry}>
          {t("words.tryAgain")}
        </Pill>
      </div>
    );
  const dates = limitDates(limit.resetsAt, limit.zone);
  const month = dates?.month ?? "";
  const title =
    limit.reason === "org-limit" ? t("private.limit.org", { org, month }) : t("private.limit.person", { month });
  return (
    <div className="private-closed" role="status" data-testid="private-limit" data-limit={limit.reason}>
      <LockIcon size={18} aria-hidden="true" />
      <span>
        <b>{title}</b>
        <i>{t("private.limit.text", { date: dates?.day ?? "" })}</i>
      </span>
      <Pill variant="soft" onClick={() => openSettings("account")}>
        {t("private.limit.usage")}
      </Pill>
    </div>
  );
}

// ---------- the composer ----------

function PrivateComposer({
  chat,
  botName,
  running,
  onLimit,
}: {
  chat: PrivateChatView;
  botName: string;
  running: boolean;
  onLimit: (limit: PrivateLimit) => void;
}) {
  const [text, setText] = useState(() => readRoomDraft(chat.id).text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const offline = useApp((state) => state.offline);
  useEffect(() => {
    saveRoomDraft(chat.id, { text, attachments: [], uploading: [] });
  }, [chat.id, text]);
  useEffect(() => () => flushRoomDraft(chat.id), [chat.id]);
  useLayoutEffect(() => {
    fitField(field.current, 180);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- measured again whenever the words change
  }, [text]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sendPrivate(chat.id, words);
      setText("");
      clearRoomDraft(chat.id);
    } catch (cause) {
      if (cause instanceof PrivateApiError && cause.code === "spend-limit")
        onLimit({
          reason: cause.detail.reason ?? "person-limit",
          resetsAt: cause.detail.resetsAt ?? "",
          ...(cause.detail.zone ? { zone: cause.detail.zone } : {}),
        });
      else if (cause instanceof PrivateApiError && cause.code === "off")
        void loadPrivateChat(chat.id, true); // an admin just turned it off: the card says so
      else setError(t("private.sendFailed"));
    } finally {
      setBusy(false);
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };
  return (
    <form className="people-composer" onSubmit={send}>
      {error && (
        <p className="people-composer-error" role="alert">
          {error}
        </p>
      )}
      <div className="people-composer-box">
        <textarea
          ref={field}
          rows={1}
          value={text}
          disabled={busy}
          aria-label={t("private.composer", { bot: botName })}
          placeholder={t("private.composer", { bot: botName })}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKey}
          onBlur={() => flushRoomDraft(chat.id)}
        />
        {running && (
          <IconButton
            type="button"
            aria-label={t("private.stop")}
            title={t("private.stop")}
            onClick={() => void stopPrivate(chat.id)}
          >
            <SquareIcon size={15} />
          </IconButton>
        )}
        <button
          type="submit"
          className="people-send"
          disabled={!text.trim() || busy || offline}
          aria-label={t("words.send")}
          title={t("words.send")}
        >
          {busy ? <Spinner size={15} /> : <SendIcon size={16} aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}
