// "Recent", the timeline of what a bot saved on its own, grouped by day (issue #66, boards `17 · Memory`). A row says what was
// remembered and where it came from; opened, it shows what was said there. Undo, Edit and More show on hover or focus; on a phone
// a row swipes to Forget. Editing makes the memory yours and locks it.
import { clsx } from "clsx";
import {
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleHelpIcon,
  CopyIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  LockIcon,
  MessageSquareIcon,
  PencilIcon,
  Redo2Icon,
  RepeatIcon,
  RotateCcwIcon,
  Undo2Icon,
} from "../../icons";
import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import {
  groupByDay,
  MEMORY_UNDO_MS,
  MEMORY_TEXT_MAX,
  sourceLine,
  type MemoryEntry,
} from "../../../../shared/memory-review.mts";
import { Menu, Pill, type MenuItem } from "../ui";
import { hidesSecret } from "../../lib/kinbot/secrets";
import { KeepButton, SourceIcon } from "./MemoryCards";
import { fmt, t } from "../../lib/i18n";
import { MaskedText } from "./SecretMark";

/** A row the person undid or couldn't undo: it stays where it was, so Redo and Try again are where the eye is. */
export type Ghost = { entry: MemoryEntry; state: "forgotten" | "failed"; until: number };

export type RowOps = {
  forget: (entry: MemoryEntry) => Promise<void>;
  restore: (entry: MemoryEntry) => Promise<void>;
  edit: (entry: MemoryEntry, text: string) => Promise<void>;
  openChat: (entry: MemoryEntry) => void;
};

const time = (iso: string) => fmt.date(new Date(iso), "time");

function Disc({ entry }: { entry: MemoryEntry }) {
  const { kind } = entry.source;
  const tone =
    kind === "chat"
      ? "bg-success-bg text-success-text"
      : kind === "routine"
        ? "bg-[color-mix(in_srgb,var(--merged)_18%,transparent)] text-merged"
        : kind === "outside" || kind === "unknown"
          ? "bg-warn-bg text-warn-text"
          : "bg-fill-2 text-muted";
  return (
    <span
      key={kind}
      className={clsx("kin-mr-disc mt-0.5 grid size-8 shrink-0 place-items-center rounded-full", tone)}
      aria-hidden="true"
    >
      {kind === "chat" ? (
        <MessageSquareIcon size={15} />
      ) : kind === "routine" ? (
        <RepeatIcon size={15} />
      ) : kind === "owner" ? (
        <PencilIcon size={14} />
      ) : kind === "earlier" ? (
        <ArchiveIcon size={14} />
      ) : kind === "unknown" ? (
        <CircleHelpIcon size={15} />
      ) : (
        <SourceIcon source={entry.source} />
      )}
    </span>
  );
}

const safeHref = (url: string | null | undefined) =>
  url && /^https?:\/\//iu.test(url) && !hidesSecret(url) ? url : null;

/** What the opened row shows: what was said where it came from, with the way back to it. */
function Evidence({ entry, onOpenChat }: { entry: MemoryEntry; onOpenChat: () => void }) {
  const { source } = entry;
  const href = safeHref(source.url);
  const showChat =
    !!source.threadId && (source.kind === "chat" || source.kind === "routine" || source.kind === "outside");
  return (
    <div className="kin-mr-evidence mt-2 rounded-xl border border-line bg-fill-1 px-3 py-2.5 text-[13px]">
      {source.quote && source.kind === "chat" && (
        <p className="leading-5 text-muted [overflow-wrap:anywhere]">“{source.quote}”</p>
      )}
      {source.kind === "outside" && (
        <p className="leading-5 text-muted [overflow-wrap:anywhere]">
          {t("memRecent.readIn", { kind: source.outside ?? "" })}{" "}
          <span className="text-fg">{source.fileName ?? source.label}</span>
          {source.quote ? ` · ${source.quote}` : ""}
        </p>
      )}
      {source.kind === "routine" && (
        <p className="leading-5 text-muted">{t("memRecent.savedRunning", { label: source.label })}</p>
      )}
      {source.kind === "owner" && (
        <p className="leading-5 text-muted">
          {t("memRecent.wrote", {
            from: entry.from
              ? entry.from.kind === "chat"
                ? t("memRecent.fromChat", { label: entry.from.label })
                : t("memRecent.fromSaved")
              : "",
          })}
        </p>
      )}
      {source.kind === "earlier" && <p className="leading-5 text-muted">{t("memRecent.inNotes")}</p>}
      {source.kind === "unknown" && <p className="leading-5 text-muted">{t("memRecent.unknownChat")}</p>}
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-text-subtle">
        {source.kind === "chat" && source.quote ? (
          <span>{t("memRecent.youAt", { time: time(source.quoteAt ?? entry.createdAt) })}</span>
        ) : (
          <span>{time(entry.createdAt)}</span>
        )}
        {showChat && (
          <button
            type="button"
            onClick={onOpenChat}
            className="inline-flex min-h-6 items-center gap-0.5 font-medium text-success-text hover:underline"
          >
            {t("words.openChat")} <ExternalLinkIcon size={11} aria-hidden="true" />
          </button>
        )}
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-6 items-center gap-0.5 font-medium text-success-text hover:underline"
          >
            {t("memRecent.openPage")} <ExternalLinkIcon size={11} aria-hidden="true" />
          </a>
        )}
      </p>
    </div>
  );
}

function EditField({
  entry,
  onCancel,
  onSave,
  name,
}: {
  entry: MemoryEntry;
  onCancel: () => void;
  onSave: (text: string) => Promise<void>;
  name: string;
}) {
  const [text, setText] = useState(entry.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const end = field.current?.value.length ?? 0;
    field.current?.focus();
    field.current?.setSelectionRange(end, end);
  }, []);
  const save = async () => {
    const next = text.replace(/\s+/gu, " ").trim();
    if (!next || saving) return;
    if (next === entry.text) return onCancel();
    setSaving(true);
    setError("");
    try {
      await onSave(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("words.saveThatFailed"));
      setSaving(false);
    }
  };
  return (
    <div className="kin-mr-edit min-w-0 flex-1">
      <textarea
        ref={field}
        value={text}
        rows={2}
        maxLength={MEMORY_TEXT_MAX}
        aria-label={t("memRecent.editThis", { name })}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey || !event.shiftKey)) {
            event.preventDefault();
            void save();
          }
        }}
        className="block w-full resize-none rounded-lg border border-line bg-fill-1 px-3 py-2 text-[15px] leading-6 outline-none"
      />
      {error && (
        <p role="alert" className="mt-1 text-[12.5px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="mr-auto inline-flex items-center gap-1.5 text-[12px] text-muted">
          <LockIcon size={12} aria-hidden="true" /> {t("memRecent.savedYours", { name })}
        </span>
        <Pill variant="soft" className="h-8 px-3.5 text-[12.5px]" onClick={onCancel}>
          {t("words.cancel")}
        </Pill>
        <KeepButton className="h-8 px-3.5 text-[12.5px]" disabled={saving || !text.trim()} onClick={() => void save()}>
          <CheckIcon size={14} aria-hidden="true" /> {t("words.save")}
        </KeepButton>
      </div>
    </div>
  );
}

/** A row that moves with a finger: past the threshold the red "Forget" panel stays open and a tap on it forgets. */
function useSwipe(enabled: boolean) {
  const [dx, setDx] = useState(0);
  const [held, setHeld] = useState(false);
  const start = useRef<{ x: number; y: number; open: boolean } | null>(null);
  const moved = useRef(false);
  const handlers = enabled
    ? {
        onPointerDown: (event: ReactPointerEvent) => {
          if (event.pointerType !== "touch") return;
          start.current = { x: event.clientX, y: event.clientY, open: held };
          moved.current = false;
        },
        onPointerMove: (event: ReactPointerEvent) => {
          const from = start.current;
          if (!from) return;
          const dxNow = event.clientX - from.x;
          if (Math.abs(event.clientY - from.y) > 18 && Math.abs(dxNow) < 12) return void (start.current = null);
          if (Math.abs(dxNow) > 8) moved.current = true;
          setDx(Math.max(-120, Math.min(0, dxNow + (from.open ? -96 : 0))));
        },
        onPointerUp: () => {
          if (!start.current) return;
          start.current = null;
          const open = dx < -56;
          setHeld(open);
          setDx(open ? -96 : 0);
        },
        onPointerCancel: () => {
          start.current = null;
          setDx(held ? -96 : 0);
        },
      }
    : {};
  return { dx, held, handlers, close: () => (setHeld(false), setDx(0)), wasSwipe: () => moved.current };
}

function Row({
  entry,
  name,
  ops,
  narrow,
  fresh,
  changedAt,
  now,
  startOpen = false,
}: {
  /** The newest row opens with what was said, as on the board, so where a memory came from is seen without a click. */
  startOpen?: boolean;
  entry: MemoryEntry;
  name: string;
  ops: RowOps;
  narrow: boolean;
  fresh: boolean;
  changedAt: number;
  now: number;
}) {
  const [open, setOpen] = useState(startOpen);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const swipe = useSwipe(narrow);
  const locked = entry.author === "owner";
  const changed = changedAt > 0 && now - changedAt < 5_000;
  const items: MenuItem[] = [
    {
      label: t("words.copy"),
      icon: <CopyIcon size={14} />,
      onSelect: () => void navigator.clipboard?.writeText(entry.text).catch(() => {}),
    },
    ...(entry.source.threadId
      ? [
          {
            label: t("words.openChat"),
            icon: <ExternalLinkIcon size={14} />,
            onSelect: () => ops.openChat(entry),
          } satisfies MenuItem,
        ]
      : []),
    "divider",
    {
      label: t("memRecent.forgetThis"),
      icon: <Undo2Icon size={14} />,
      danger: true,
      onSelect: () => void ops.forget(entry),
    },
  ];
  const forget = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await ops.forget(entry);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="kin-mr-swipe relative list-none" data-new={fresh ? "" : undefined}>
      {narrow && (
        <div
          className="kin-mr-forget absolute inset-y-0 right-0 flex w-[110px] items-center justify-center rounded-r-xl bg-danger-bg"
          aria-hidden={!swipe.held}
        >
          <button
            type="button"
            tabIndex={swipe.held ? 0 : -1}
            onClick={() => void forget()}
            className="flex h-full w-full flex-col items-center justify-center gap-1 text-[13px] font-semibold text-danger"
          >
            <Undo2Icon size={16} aria-hidden="true" /> {t("memRecent.forget")}
          </button>
        </div>
      )}
      <div
        {...swipe.handlers}
        style={swipe.dx ? { transform: `translateX(${swipe.dx}px)` } : undefined}
        data-changed={changed ? "" : undefined}
        data-open={open ? "" : undefined}
        className={clsx(
          "kin-mr-row group relative flex gap-3 rounded-xl border border-line bg-card px-3 py-2.5",
          swipe.dx === 0 && "kin-mr-settle",
        )}
      >
        <Disc entry={entry} />
        {editing ? (
          <EditField
            entry={entry}
            name={name}
            onCancel={() => setEditing(false)}
            onSave={async (text) => {
              await ops.edit(entry, text);
              setEditing(false);
            }}
          />
        ) : (
          <>
            <div
              role="button"
              tabIndex={0}
              aria-expanded={open}
              aria-label={t("memRecent.showSource", { text: entry.text })}
              className="min-w-0 flex-1 cursor-pointer text-left outline-none"
              onClick={() => !swipe.wasSwipe() && (swipe.held ? swipe.close() : setOpen((value) => !value))}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setOpen((value) => !value);
                }
              }}
            >
              <p className="text-[15px] leading-[22px] font-medium [overflow-wrap:anywhere]">
                <MaskedText text={entry.text} interactive={false} />
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-muted">
                {locked && <LockIcon size={11} aria-label={t("memRecent.locked")} className="shrink-0" />}
                <span className="min-w-0 truncate">{sourceLine(entry.source)}</span>
                <span aria-hidden="true">·</span>
                <span>{time(entry.createdAt)}</span>
              </p>
              {changed && (
                <p className="kin-mr-changed mt-1 text-[12px] text-muted">
                  {t("memRecent.editedElsewhere", { time: time(entry.updatedAt) })}
                </p>
              )}
              {open && <Evidence entry={entry} onOpenChat={() => ops.openChat(entry)} />}
            </div>
            <div className="kin-mr-actions flex shrink-0 items-start gap-1.5 self-start">
              <Pill
                variant="soft"
                className="h-8 gap-1 px-2.5 text-[12.5px]"
                disabled={busy}
                onClick={() => void forget()}
                aria-label={t("memRecent.undoForget", { text: entry.text })}
              >
                <Undo2Icon size={13} aria-hidden="true" /> {t("words.undo")}
              </Pill>
              <Pill
                variant="soft"
                className="h-8 gap-1 px-2.5 text-[12.5px]"
                onClick={() => setEditing(true)}
                aria-label={t("memRecent.editQuoted", { text: entry.text })}
              >
                <PencilIcon size={12} aria-hidden="true" /> {t("words.edit")}
              </Pill>
              <button
                type="button"
                aria-label={t("words.more")}
                aria-haspopup="menu"
                className="grid size-8 place-items-center rounded-full bg-fill-2 hover:bg-hover"
                onClick={(event) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  setMenu({ x: box.right, y: box.bottom + 4 });
                }}
              >
                <EllipsisIcon size={15} aria-hidden="true" />
              </button>
            </div>
            {!open && !narrow && (
              <ChevronDownIcon
                size={15}
                aria-hidden="true"
                className="kin-mr-chevron mt-1.5 shrink-0 text-muted group-hover:hidden"
              />
            )}
          </>
        )}
      </div>
      {menu && <Menu items={items} x={menu.x} y={menu.y} flipX={menu.x} onClose={() => setMenu(null)} />}
    </li>
  );
}

function GhostRow({
  ghost,
  now,
  onRestore,
  onRetry,
}: {
  ghost: Ghost;
  now: number;
  onRestore: () => void;
  onRetry: () => void;
}) {
  const left = Math.max(0, Math.ceil((ghost.until - now) / 1000));
  if (ghost.state === "failed") {
    return (
      <li className="kin-mr-ghost list-none">
        <div className="flex items-center gap-3 rounded-xl border border-danger bg-card px-3 py-2.5" role="alert">
          <Disc entry={ghost.entry} />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] leading-[22px] font-medium [overflow-wrap:anywhere]">{ghost.entry.text}</p>
            <p className="text-[12.5px] text-danger">{t("words.forgetFailed")}</p>
          </div>
          <Pill variant="soft" className="h-8 gap-1 px-3 text-[12.5px]" onClick={onRetry}>
            <RotateCcwIcon size={13} aria-hidden="true" /> {t("words.tryAgain")}
          </Pill>
        </div>
      </li>
    );
  }
  return (
    <li className="kin-mr-ghost list-none">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-card px-3 py-2.5 opacity-60">
        <Disc entry={ghost.entry} />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-[22px] font-medium line-through decoration-muted [overflow-wrap:anywhere]">
            {ghost.entry.text}
          </p>
          <p className="text-[12.5px] text-muted">{t("memRecent.forgottenNow")}</p>
        </div>
      </div>
      <div className="mt-1.5 inline-flex items-center gap-1 rounded-xl border border-line bg-card py-1 pr-1 pl-3 text-[12.5px] text-muted">
        <Undo2Icon size={13} aria-hidden="true" /> {t("words.forgotten")}
        <Pill
          variant="soft"
          className="ml-2 h-7 gap-1 px-2.5 text-[12.5px]"
          onClick={onRestore}
          aria-label={t("memRecent.redoLabel", { text: ghost.entry.text, left })}
        >
          <Redo2Icon size={12} aria-hidden="true" /> {t("words.redo")}
        </Pill>
        <span className="pr-2 tabular-nums" aria-hidden="true">
          {Math.min(left, MEMORY_UNDO_MS / 1000)} s
        </span>
      </div>
    </li>
  );
}

export function MemoryRecent({
  name,
  entries,
  ghosts,
  ops,
  narrow,
  fresh,
  changed,
  now,
  empty,
  onRestore,
  onRetry,
  footer,
}: {
  name: string;
  entries: MemoryEntry[];
  ghosts: Ghost[];
  ops: RowOps;
  narrow: boolean;
  /** Ids that arrived since the page was drawn: they slide in at the top of their day. */
  fresh: ReadonlySet<string>;
  /** When another device changed an entry, by id: it is highlighted for a moment. */
  changed: Readonly<Record<string, number>>;
  now: number;
  empty: ReactNode;
  onRestore: (ghost: Ghost) => void;
  onRetry: (ghost: Ghost) => void;
  footer?: ReactNode;
}) {
  // On a phone a few rows come first, so "About you" is in reach right under them (board `17 · Memory · Phone`).
  const [more, setMore] = useState(0);
  const limit = (narrow ? 3 : 8) + more;
  const merged = useMemo(() => {
    const ghostIds = new Set(ghosts.map((ghost) => ghost.entry.id));
    const live = entries.filter((entry) => !ghostIds.has(entry.id));
    return [
      ...live.map((entry) => ({ entry, ghost: null as Ghost | null })),
      ...ghosts.map((ghost) => ({ entry: ghost.entry, ghost })),
    ].toSorted((a, b) => b.entry.createdAt.localeCompare(a.entry.createdAt));
  }, [entries, ghosts]);
  if (merged.length === 0) return <>{empty}</>;
  const shown = merged.slice(0, limit);
  const days = groupByDay(shown.map((row) => ({ ...row, createdAt: row.entry.createdAt })));
  const older = merged.length - shown.length;
  return (
    <div>
      {days.map(({ day, items }) => (
        <section key={day} aria-label={day}>
          <h4 className="kin-mr-day flex items-center gap-3 pt-3 pb-2 text-[11.5px] font-medium tracking-wide text-text-subtle uppercase">
            {day}
            <span aria-hidden="true" className="h-px flex-1 bg-line" />
          </h4>
          <ul className="flex flex-col gap-2">
            {items.map(({ entry, ghost }) =>
              ghost ? (
                <GhostRow
                  key={entry.id}
                  ghost={ghost}
                  now={now}
                  onRestore={() => onRestore(ghost)}
                  onRetry={() => onRetry(ghost)}
                />
              ) : (
                <Row
                  key={entry.id}
                  entry={entry}
                  name={name}
                  ops={ops}
                  narrow={narrow}
                  fresh={fresh.has(entry.id)}
                  changedAt={changed[entry.id] ?? 0}
                  now={now}
                  startOpen={!narrow && entry.id === shown[0]?.entry.id && !!entry.source.quote}
                />
              ),
            )}
          </ul>
        </section>
      ))}
      {older > 0 && (
        <button
          type="button"
          onClick={() => setMore((value) => value + 20)}
          className="mt-3 inline-flex min-h-10 items-center gap-1 px-2 text-[13.5px] font-medium text-success-text hover:underline"
        >
          {t("memRecent.showOlder", { count: older })} <ChevronDownIcon size={14} aria-hidden="true" />
        </button>
      )}
      {footer}
    </div>
  );
}
