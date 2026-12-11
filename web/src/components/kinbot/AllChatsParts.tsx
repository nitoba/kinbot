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
import { botTokens } from "../../lib/kinbot/botTokens";
import { Pill } from "../ui";
import { Empty, Note, Tile } from "./finish";
import { Scene } from "./Scene";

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
        data-pill={danger ? "danger" : "tonal"}
        onClick={run}
        disabled={offline}
        className={clsx(
          "kf-btn shrink-0",
          narrow && "min-h-11",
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
        "kin-selbar fixed z-30",
        narrow ? "right-2 bottom-2 left-2" : "bottom-6 left-1/2 h-[56px] max-w-[calc(100vw-32px)] -translate-x-1/2",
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
    <div className="px-3 pt-3 md:px-5">
      <Note
        tone={tone}
        icon={icon ?? <CircleAlertIcon size={16} />}
        action={
          action && (
            <Pill variant="soft" onClick={action.run} className="max-md:min-h-11">
              {action.label}
            </Pill>
          )
        }
      >
        {children}
      </Note>
    </div>
  );
}

export const OfflineNotice = ({ since }: { since: string }) => (
  <Notice tone="warn" icon={<WifiOffIcon size={16} />}>
    {t("allParts.offline", { since })}
  </Notice>
);

/** The first time: every bot has only its main conversation. */
export function FirstTime({ bots, onNewChat, busy }: { bots: readonly Bot[]; onNewChat: () => void; busy: boolean }) {
  return (
    <section aria-label={t("allParts.gettingStarted")} className="all-first kf-card" style={botTokens(bots[0]?.color)}>
      <Scene bots={bots} mood="happy" size="card" />
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-[19px] leading-6 font-semibold text-balance">
          {t("allParts.eachBot", { count: bots.length, noun: bots.length === 1 ? "bot" : "bots" })}
        </h2>
        <p className="mt-1 max-w-[44ch] text-[13.5px] leading-5 text-pretty text-muted">{t("allParts.startTopic")}</p>
        <Pill onClick={onNewChat} loading={busy} className="mt-4 max-md:min-h-11">
          <SquarePenIcon size={15} aria-hidden="true" /> {t("words.newChat")}
        </Pill>
      </div>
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
    <div role="status" className="all-none kf-card">
      <Empty
        title={title}
        action={
          actions.length > 0 && (
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {actions.map((action) => (
                <Pill key={action.label} variant="soft" onClick={action.run} className="max-md:min-h-11">
                  {action.label}
                </Pill>
              ))}
            </div>
          )
        }
      >
        {detail}
      </Empty>
    </div>
  );
}

/** Rows in the final layout while the first answer is on its way; one sweep for the group. */
export function ListSkeleton() {
  return (
    <div aria-label={t("words.loadingChatsLabel")} className="px-3 pt-3 md:px-5">
      <Skeleton width={64} height={10} radius={5} className="mb-3 ml-1" />
      <div className="all-group">
        {[38, 26, 44, 31, 22].map((width, index) => (
          <div key={index} className="flex min-h-[64px] items-center gap-3.5 px-3">
            <Skeleton width={38} height={38} radius={19} className="shrink-0" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton width={`${width}%`} height={11} radius={6} />
              <Skeleton width={`${width + 22}%`} height={9} radius={5} />
            </div>
            <Skeleton width={38} height={9} radius={5} />
          </div>
        ))}
      </div>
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
    <section aria-label={t("words.files")} className="px-3 pb-6 md:px-5">
      <h2 className="all-group-title all-group-still">
        {t("words.files")} <span className="tabular font-normal text-text-subtle">{files.length}</span>
      </h2>
      <ul className="all-group">
        {files.map((file) => {
          const name = file.path.split("/").at(-1) ?? file.path;
          return (
            <li key={`${file.botSlug}:${file.path}`}>
              <button
                type="button"
                onClick={() => onOpen(file)}
                className="kin-all-row w-full gap-3.5 px-3 text-left"
              >
                <Tile>
                  <FileTextIcon size={18} aria-hidden="true" />
                </Tile>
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
