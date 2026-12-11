// The smaller parts of the All chats page: the bar for several selected chats, the notices (offline, a source that
// failed), the empty and loading states, and the files a search found.
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CircleAlertIcon,
  FileTextIcon,
  MailOpenIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  TrashIcon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import type { ReactNode } from "react";
import type { BulkPlan } from "../../lib/kinbot/allChats";
import type { FileHit } from "../../lib/kinbot/chatSearch";
import type { Bot } from "../../lib/types";
import { Highlight } from "./Highlight";
import { Skeleton } from "./Shimmer";
import { t } from "../../lib/i18n";

export function SelectionBar({
  count,
  plan,
  offline,
  narrow,
  onRead,
  onPin,
  onArchive,
  onReopen,
  onDelete,
  onClear,
}: {
  count: number;
  plan: BulkPlan;
  offline: boolean;
  narrow: boolean;
  onRead: () => void;
  onPin: () => void;
  onArchive: () => void;
  onReopen: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const button = (label: string, icon: ReactNode, eligible: number, run: () => void, danger = false) =>
    eligible > 0 && (
      <button
        type="button"
        onClick={run}
        disabled={offline}
        className={clsx(
          "flex shrink-0 items-center gap-1.5 rounded-lg bg-fill-1 px-3.5 text-[13px] font-medium whitespace-nowrap hover:bg-hover disabled:opacity-40",
          narrow ? "h-11" : "h-[34px]",
          danger ? "text-danger" : "text-fg",
        )}
      >
        {icon} {label}
        {count > 1 && eligible !== count && <span className="tabular text-muted">{eligible}</span>}
      </button>
    );
  return (
    <ScrollStrip
      role="toolbar"
      aria-label={t("allParts.selected")}
      outer={clsx(
        "kin-selbar fixed z-30 rounded-2xl border border-line-strong bg-elevated shadow-[var(--shadow-pop)]",
        narrow ? "right-2 bottom-2 left-2" : "bottom-6 left-1/2 h-[52px] max-w-[calc(100vw-32px)] -translate-x-1/2",
      )}
      className={clsx("items-center gap-1.5 px-2", narrow ? "py-1.5" : "pl-4")}
    >
      <span className="tabular shrink-0 pr-1 text-[13.5px] font-semibold" aria-live="polite">
        {t("allParts.selectedCount", { count })}
      </span>
      <span className="h-[22px] w-px shrink-0 bg-line" aria-hidden="true" />
      {button(t("words.markRead"), <MailOpenIcon size={14} aria-hidden="true" />, plan.read.length, onRead)}
      {button(
        plan.unpin ? t("words.unpin") : t("words.pin"),
        plan.unpin ? <PinOffIcon size={14} aria-hidden="true" /> : <PinIcon size={14} aria-hidden="true" />,
        plan.pin.length,
        onPin,
      )}
      {button(t("words.archive"), <ArchiveIcon size={14} aria-hidden="true" />, plan.archive.length, onArchive)}
      {button(t("words.reopen"), <ArchiveRestoreIcon size={14} aria-hidden="true" />, plan.reopen.length, onReopen)}
      {button(t("words.deleteForever"), <TrashIcon size={14} aria-hidden="true" />, plan.remove.length, onDelete, true)}
      <button
        type="button"
        aria-label={t("words.clearSelection")}
        onClick={onClear}
        className={clsx(
          "grid shrink-0 place-items-center rounded-lg text-muted hover:bg-hover",
          narrow ? "size-11" : "size-[34px]",
        )}
      >
        <XIcon size={16} aria-hidden="true" />
      </button>
    </ScrollStrip>
  );
}

/** A line above the list: tone `warn` for what's wrong with the data, `danger` for what failed. */
export function Notice({
  tone,
  icon,
  children,
  action,
}: {
  tone: "warn" | "danger";
  icon?: ReactNode;
  children: ReactNode;
  action?: { label: string; run: () => void };
}) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={clsx(
        "mx-3 mb-1 flex items-center gap-2.5 rounded-lg px-3 py-2 text-[12.5px] md:mx-4",
        tone === "warn" ? "bg-warn-bg text-warn-text" : "bg-danger-bg text-danger-text",
      )}
    >
      {icon ?? <CircleAlertIcon size={14} aria-hidden="true" className="shrink-0" />}
      <span className="min-w-0 flex-1">{children}</span>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className="min-h-8 shrink-0 rounded-md px-2 font-semibold underline underline-offset-2 max-md:min-h-11"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

export const OfflineNotice = ({ since }: { since: string }) => (
  <Notice tone="warn" icon={<WifiOffIcon size={14} aria-hidden="true" className="shrink-0" />}>
    {t("allParts.offline", { since })}
  </Notice>
);

/** The first time: every bot has only its main conversation. */
export function FirstTime({ bots, onNewChat, busy }: { bots: number; onNewChat: () => void; busy: boolean }) {
  return (
    <section
      aria-label={t("allParts.gettingStarted")}
      className="mx-3 mb-2 rounded-xl border border-dashed border-line px-4 py-4 md:mx-4"
    >
      <h2 className="font-display text-[15px] font-semibold">
        {t("allParts.eachBot", { count: bots, noun: bots === 1 ? "bot" : "bots" })}
      </h2>
      <p className="mt-1 text-[13px] text-muted">{t("allParts.startTopic")}</p>
      <button
        type="button"
        onClick={onNewChat}
        disabled={busy}
        className="mt-3 flex min-h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot disabled:opacity-50 max-md:min-h-11"
      >
        <SquarePenIcon size={14} aria-hidden="true" /> {t("words.newChat")}
      </button>
    </section>
  );
}

export function NoResults({
  title,
  detail,
  actions,
}: {
  title: string;
  detail?: string;
  actions: { label: string; run: () => void }[];
}) {
  return (
    <div role="status" className="grid place-items-center gap-1.5 px-6 py-12 text-center">
      <p className="text-[14px] font-medium">{title}</p>
      {detail && <p className="text-[13px] text-muted">{detail}</p>}
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        {actions.map((action, index) => (
          <button
            key={action.label}
            type="button"
            onClick={action.run}
            className={clsx(
              "min-h-9 rounded-lg px-3.5 text-[13px] font-medium max-md:min-h-11",
              index === 0 ? "border border-line hover:bg-hover" : "bg-fill-1 hover:bg-hover",
            )}
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Rows in the final layout while the first answer is on its way; one sweep for the group. */
export function ListSkeleton() {
  return (
    <div
      role="status"
      aria-label={t("words.loadingChatsLabel")}
      className="shimmer-container flex flex-col gap-3.5 px-4 py-3"
    >
      {[78, 62, 70, 54, 66].map((width, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton width={28} height={28} radius={14} />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton width={`${width}%`} height={11} />
            <Skeleton width={`${width - 20}%`} height={9} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The files a search found: the name, the bot, and the line that matched. */
export function FilesGroup({
  files,
  bots,
  query,
  onOpen,
}: {
  files: readonly FileHit[];
  bots: ReadonlyMap<string, Bot>;
  query: string;
  onOpen: (file: FileHit) => void;
}) {
  if (!files.length) return null;
  return (
    <section aria-label={t("words.files")} className="mt-1">
      <h2 className="flex items-baseline gap-2 px-4 pt-3 pb-1 text-[11.5px] font-semibold text-muted">
        {t("words.files")} <span className="tabular font-normal text-text-subtle">{files.length}</span>
      </h2>
      <ul className="flex flex-col gap-0.5 px-2 md:px-3">
        {files.map((file) => {
          const name = file.path.split("/").at(-1) ?? file.path;
          return (
            <li key={`${file.botSlug}:${file.path}`}>
              <button
                type="button"
                onClick={() => onOpen(file)}
                className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-hover max-md:min-h-14"
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-md bg-fill-1 text-muted">
                  <FileTextIcon size={14} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px]">
                    <Highlight text={name} query={query} />
                  </span>
                  <span className="block truncate text-[12px] text-muted">
                    {bots.get(file.botSlug)?.name ?? file.botSlug} · {file.path}
                    {file.line && (
                      <>
                        {" "}
                        {t("words.lineNumber", { number: file.line.number })}{" "}
                        <Highlight text={file.line.text} query={query} />
                      </>
                    )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
