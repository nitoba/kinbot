// fork: the sidebar's way to the All chats page ("All chats Nav" in docs/design), beside Needs you.
import { clsx } from "clsx";
import { MessagesSquare } from "lucide-react";
import { openAllChats } from "../../store";

export function AllChatsRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  return (
    <button
      type="button"
      onClick={openAllChats}
      aria-label="All chats"
      title={compact ? "All chats" : undefined}
      aria-current={current ? "page" : undefined}
      className={clsx(
        "relative flex min-w-0 items-center rounded-[10px] text-left transition-colors",
        compact ? "mt-2 size-[54px] justify-center" : "col-span-full w-full gap-3 px-2",
        !compact && (large ? "py-[9px]" : "py-[7px]"),
        current ? "bg-active" : "hover:bg-hover",
      )}
    >
      <span
        className={clsx(
          "grid shrink-0 place-items-center rounded-[12px] text-muted",
          !compact && "border border-line",
          large ? "size-11" : "size-9",
        )}
      >
        <MessagesSquare size={large ? 20 : 17} aria-hidden="true" />
      </span>
      {!compact && <span className="min-w-0 flex-1 text-[13.5px]">All chats</span>}
    </button>
  );
}
