// fork: the parts ⌘K draws for chats and files (delivery 5; "07 · Modal · Search ⌘K" in docs/design): a group's heading,
// a chat with its match count and the excerpt lit up, a file with the line that matched, and the footer with the keys.
import { FileText } from "lucide-react";
import type { ChatResult } from "../../lib/fork/allChats";
import { excerpt, type FileHit } from "../../lib/fork/chatSearch";
import { Highlight } from "./Highlight";

export const matchesLabel = (count: number, capped: boolean) =>
  `${count}${capped ? "+" : ""} ${count === 1 && !capped ? "match" : "matches"}`;

export function GroupHeading({ label }: { label: string }) {
  return (
    <div role="presentation" className="px-2.5 pt-2 pb-1 text-[11.5px] font-semibold text-muted">
      {label}
    </div>
  );
}

/** What a chat result says under its title: the bot, then the first excerpt with the words lit. */
export function ChatDetail({ chat, bot, query }: { chat: ChatResult; bot: string; query: string }) {
  const snippet = chat.snippets[0];
  return (
    <>
      <span className="shrink-0">{bot}</span>
      {snippet && (
        <span className="min-w-0 truncate text-[var(--text-subtle)]">
          · “<Highlight text={excerpt(snippet, query, 48)} query={query} />”
        </span>
      )}
    </>
  );
}

/** The right edge of a chat result: how many matches, or that it's archived. */
export function ChatMeta({ chat, capped }: { chat: ChatResult; capped: boolean }) {
  const parts = [chat.archived ? "archived" : null, chat.count > 0 ? matchesLabel(chat.count, capped) : null].filter(
    Boolean,
  );
  return <span className="text-[11.5px] text-faint">{parts.join(" · ") || "Chat"}</span>;
}

export function FileIcon() {
  return <FileText size={16} aria-hidden="true" />;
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
          · line {file.line.number} · <Highlight text={file.line.text} query={query} />
        </span>
      )}
    </>
  );
}

const KEYS: [string, string][] = [
  ["↑↓", "move"],
  ["↵", "open"],
  ["Esc", "close"],
];

/** The keys, and what is being searched (the dialog's scope). */
export function SearchFooter({ scope }: { scope: string }) {
  return (
    <div
      style={{ order: 3 }}
      className="search-foot hidden items-center gap-4 border-t border-line bg-sidebar px-[18px] py-2.5 text-[11.5px] text-muted md:flex"
    >
      {KEYS.map(([key, label]) => (
        <span key={key} className="flex items-center gap-1.5">
          <kbd className="rounded border border-line px-1.5 py-px font-mono text-[10.5px] text-[var(--text-subtle)]">
            {key}
          </kbd>{" "}
          {label}
        </span>
      ))}
      <span className="flex-1" />
      <span className="truncate text-[var(--text-subtle)]">{scope}</span>
    </div>
  );
}
