// fork: the "Delete forever" confirmation ("05 · All chats · Delete forever" in docs/design). One chat from a menu or
// several from the All chats page. Deleting is only for archived chats; the caller says which.
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Modal, Pill } from "../ui";
import { Spinner } from "./Shimmer";

/** `onDelete` resolves when every chat is gone, or throws a message to show; the dialog stays open on a throw. */
export function DeleteChatsDialog({
  titles,
  botName,
  onClose,
  onDelete,
}: {
  titles: readonly string[];
  /** Whose chats these are, when they all belong to one bot. */
  botName?: string;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = titles.length === 1;
  const heading = one ? `Delete “${titles[0]}” forever?` : `Delete ${titles.length} chats forever?`;
  const confirm = async () => {
    setBusy(true);
    try {
      await onDelete();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't delete.");
      setBusy(false);
    }
  };
  return (
    <Modal label={heading} onClose={onClose} className="w-[min(440px,94vw)]">
      <div className="p-5">
        {/* The board's head: a red-tinted trash tile, then the question (no × row). */}
        <span
          aria-hidden="true"
          className="mb-3.5 grid size-10 place-items-center rounded-[11px] bg-danger-bg text-danger-text"
        >
          <Trash2 size={18} />
        </span>
        <h2 className="font-display text-[15px] leading-5 font-semibold break-words">{heading}</h2>
        <p className="mt-2 text-[13.5px] leading-6 text-muted">
          {one ? "The chat and its messages are" : "The chats and their messages are"} deleted from T3 Code.{" "}
          {botName ?? "The bot"} keeps what it saved to memory and files in its Library.
        </p>
        {!one && (
          <ul className="mt-3 max-h-32 overflow-y-auto rounded-lg bg-fill-1 px-3 py-2 text-[12.5px] text-muted">
            {titles.slice(0, 20).map((title, index) => (
              <li key={index} className="truncate">
                {title}
              </li>
            ))}
            {titles.length > 20 && <li>and {titles.length - 20} more</li>}
          </ul>
        )}
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <span className="mr-auto text-[12px] text-danger-text">This can't be undone</span>
          <Pill variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Pill>
          <Pill variant="danger" onClick={() => void confirm()} disabled={busy}>
            {busy ? <Spinner /> : <Trash2 size={14} aria-hidden="true" />} Delete forever
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
