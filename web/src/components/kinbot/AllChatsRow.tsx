// The sidebar's way to the All chats page ("All chats Nav" in docs/design), beside Needs you.
import { MessagesSquareIcon } from "../../icons";
import { openAllChats } from "../../store";
import { NavRow } from "./NavRow";
import { useChatCount } from "./useSidebarCounts";
import { t } from "../../lib/i18n";

export function AllChatsRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  const count = useChatCount();
  return (
    <NavRow
      icon={MessagesSquareIcon}
      label={t("sidebar.chats")}
      large={large}
      compact={compact}
      current={current}
      onClick={openAllChats}
      count={{ value: count, tone: "neutral" }}
      description={count ? `${count} open ${count === 1 ? "chat" : "chats"}` : undefined}
    />
  );
}
