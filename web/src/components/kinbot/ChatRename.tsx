// Renaming a chat in place (#293), everywhere a chat's name is drawn outside the chat list's own rows: the conversation's
// header and Home's "Continue where you left off". Enter or ✓ saves, Esc or ✕ leaves the name as it was, and leaving the field
// saves it. A name that is empty or unchanged is no rename. The person's name is theirs for good: `renameChat` says so
// to the gateway (lib/kinbot/chatActions.ts).
import { clsx } from "clsx";
import { useRef, useState } from "react";
import { CheckIcon, PencilIcon, SparklesIcon, XIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { renameChat } from "../../lib/kinbot/chatActions";
import { useChatTitles } from "../../lib/kinbot/chatTitles";
import { toast } from "../../store";

/** Runs a rename and tells the person, without a crash, when T3 refuses it. */
export function useRename() {
  return (threadId: string, from: string, to: string) => {
    const title = to.replace(/\s+/g, " ").trim();
    if (!title || title === from) return;
    void renameChat(threadId, title).catch(() => toast(t("chatMenu.renameFailed")));
  };
}

/**
 * The field a name is typed in. It takes the focus with the name selected. `onDone(title)` has the typed name when it is to be
 * kept, and `null` when the person left it as it was.
 */
export function InlineRename({
  value,
  label,
  onDone,
  className,
}: {
  value: string;
  label: string;
  onDone: (title: string | null) => void;
  className?: string;
}) {
  const [text, setText] = useState(value);
  const finished = useRef(false);
  const done = (title: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(title);
  };
  return (
    <form
      className={clsx("kin-rename", className)}
      onSubmit={(event) => {
        event.preventDefault();
        done(text);
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <input
        value={text}
        aria-label={label}
        maxLength={120}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setText(event.target.value)}
        onBlur={(event) => {
          // Pressing ✓ or ✕ is its own answer: the field only saves when the focus goes anywhere else.
          const next = event.relatedTarget as HTMLElement | null;
          if (next?.closest("[data-rename-action]")) return;
          done(text);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") {
            event.preventDefault();
            done(null);
          }
        }}
        className="kin-rename-field"
      />
      <button type="submit" data-rename-action="" aria-label={t("chatName.save")} className="kin-rename-btn" data-ok="">
        <CheckIcon size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        data-rename-action=""
        aria-label={t("chatName.cancel")}
        className="kin-rename-btn"
        onClick={() => done(null)}
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
    </form>
  );
}

/** A small mark that says whose a chat's name is: its bot's (a sparkle), or the person's (a pencil). Nothing for a chat nobody named. */
export function TitleMark({ threadId, className }: { threadId: string; className?: string }) {
  const by = useChatTitles((state) => state.titles[threadId]);
  if (!by) return null;
  const label = by === "bot" ? t("chatName.byBot") : t("chatName.byHand");
  return (
    <span role="img" aria-label={label} title={label} data-by={by} className={clsx("kin-title-mark", className)}>
      {by === "bot" ? <SparklesIcon size={12} aria-hidden="true" /> : <PencilIcon size={12} aria-hidden="true" />}
    </span>
  );
}
