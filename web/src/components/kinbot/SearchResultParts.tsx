// The parts ⌘K draws for chats and files (delivery 5; "07 · Modal · Search ⌘K" in docs/design): a group's heading,
// a chat with its match count and the excerpt lit up, a file with the line that matched, an action's shortcut, the
// filter's spoken name, and the footer with the keys.
import { useState } from "react";
import { FileTextIcon, SearchIcon } from "../../icons";
import type { ChatResult } from "../../lib/kinbot/allChats";
import { excerpt, type FileHit } from "../../lib/kinbot/chatSearch";
import { shortcutLabel } from "../../lib/kinbot/searchActions";
import { Pill } from "../ui";
import { Highlight } from "./Highlight";
import { KinbotMark } from "./KinbotMark";
import { t } from "../../lib/i18n";
import type { MessageKey } from "../../../../shared/i18n/index.mts";

export const matchesLabel = (count: number) => t("memSearch.matches", { count });

export function GroupHeading({ label }: { label: string }) {
  return (
    <div role="presentation" className="px-3 pt-3 pb-1.5 text-[12.5px] font-semibold text-muted">
      {label}
    </div>
  );
}

/**
 * Frame "Chat search · no results": says what was asked and what was searched (the sources the palette really reads),
 * and offers the two ways out: clear the words, or widen a narrowed filter. No count of chats: T3 gives none.
 */
export function SearchEmpty({
  query,
  filter,
  onClear,
  onAll,
}: {
  query: string;
  filter: string;
  onClear: () => void;
  onAll: () => void;
}) {
  const shown = query.length > 40 ? `${query.slice(0, 40)}…` : query;
  return (
    <div className="kin-search-empty fade-up grid min-h-[220px] place-content-center justify-items-center gap-1 px-6 py-9 text-center">
      <span className="kf-empty-art">
        {query ? <KinbotMark size={60} mood="thinking" follow /> : <SearchIcon size={30} aria-hidden="true" />}
      </span>
      <p className="text-[15px] font-semibold text-balance text-fg">
        {shown ? t("searchParts.nothing", { query: shown }) : t("searchParts.noMatches")}
      </p>
      <p className="max-w-[360px] text-[13px] text-balance text-muted">
        {filter === "All"
          ? t("searchParts.searched")
          : t("searchParts.onlySearched", { filter: filterLabel(filter).toLowerCase() })}
      </p>
      <div className="mt-3 flex gap-2">
        {query && (
          <Pill variant="soft" onClick={onClear}>
            {t("words.clearSearch")}
          </Pill>
        )}
        {filter !== "All" && (
          <Pill variant="soft" onClick={onAll}>
            {t("searchParts.everything")}
          </Pill>
        )}
      </div>
    </div>
  );
}

/** An action's shortcut, where the app really gets it; none for a key the browser keeps (Ctrl N off a Mac). */
export function ActionKeys({ keys }: { keys?: string }) {
  const label = keys ? shortcutLabel(keys) : null;
  return label ? <kbd className="kin-kbd">{label}</kbd> : null;
}

/**
 * Says the filter Tab moved to, since focus stays in the input. Quiet when the palette opens; once the filter has
 * moved, every filter is said, "All" included.
 */
export function FilterStatus({ filter }: { filter: string }) {
  const [first] = useState(filter);
  const [moved, setMoved] = useState(false);
  if (!moved && filter !== first) setMoved(true);
  return (
    <span role="status" className="sr-only">
      {moved || filter !== first ? t("searchParts.showing", { filter: filterLabel(filter) }) : ""}
    </span>
  );
}

/** What a chat result says under its title: the bot, then the first excerpt with the words lit. */
export function ChatDetail({ chat, bot, query }: { chat: ChatResult; bot: string; query: string }) {
  const snippet = chat.snippets[0];
  return (
    <>
      <span className="shrink-0">{bot}</span>
      {snippet && (
        <span className="min-w-0 truncate text-text-subtle">
          · “<Highlight text={excerpt(snippet, query, 48)} query={query} />”
        </span>
      )}
    </>
  );
}

/** The right edge of a chat result: how many matches, or that it's archived. */
export function ChatMeta({ chat }: { chat: ChatResult }) {
  const parts = [chat.archived ? t("search.archived") : null, chat.count > 0 ? matchesLabel(chat.count) : null].filter(Boolean);
  return <span className="tabular shrink-0 text-[12px] text-muted">{parts.join(" · ") || t("words.chat")}</span>;
}

export function FileIcon() {
  return <FileTextIcon size={16} aria-hidden="true" />;
}

/** The file's folder, and the line that matched when its contents did. */
export function FileDetail({
  file,
  bot,
  query,
}: {
  file: { path: string; line?: FileHit["line"] };
  bot: string;
  query: string;
}) {
  return (
    <>
      <span className="min-w-0 truncate">
        {bot} · {file.path}
      </span>
      {file.line && (
        <span className="min-w-0 truncate">
          {t("words.lineSuffix", { number: file.line.number })} <Highlight text={file.line.text} query={query} />
        </span>
      )}
    </>
  );
}

/** A filter or a group heading as it is read; the English name stays the id. */
export const filterLabel = (name: string) => t(`search.filter.${name}` as MessageKey);

const KEYS: [string, "move" | "open" | "filter" | "close"][] = [
  ["↑↓", "move"],
  ["↵", "open"],
  ["Tab", "filter"],
  ["Esc", "close"],
];

/** The keys, and what is being searched (the dialog's scope). */
export function SearchFooter({ scope }: { scope: string }) {
  return (
    <div
      style={{ order: 3 }}
      className="search-foot hidden items-center gap-4 border-t border-line px-[18px] py-3 text-[12px] text-muted md:flex"
    >
      {KEYS.map(([key, label]) => (
        <span key={key} className="flex items-center gap-1.5">
          <kbd className="kin-kbd">{key}</kbd>{" "}
          {t(`search.key.${label}`)}
        </span>
      ))}
      <span className="flex-1" />
      <span className="truncate text-text-subtle">{scope}</span>
    </div>
  );
}
