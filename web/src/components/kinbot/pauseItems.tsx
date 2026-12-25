// "Pause Atlas" in a bot's menus (section 54): the chat column's, the sidebar's and the phone's say the same.
import type { BotPauseView } from "../../../../shared/bot-pause.mts";
import { ClockIcon, PauseIcon, PlayIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { resumeBot } from "../../lib/kinbot/pauseStore";
import { usePauseOf } from "../../lib/kinbot/usePause";
import { openDialog, toast } from "../../store";
import type { Bot } from "../../lib/types";
import type { MenuItem } from "../ui";

export function pauseItems(bot: Pick<Bot, "slug" | "name">, pause: BotPauseView | undefined): MenuItem[] {
  const { slug, name } = bot;
  if (pause?.phase === "paused")
    return [
      {
        label: t("pause.menuBack", { name }),
        icon: <PlayIcon size={14} />,
        onSelect: () => void resumeBot(slug).catch((error: Error) => toast(error.message || t("pause.error"))),
      },
      {
        label: t("pause.menuSeen"),
        icon: <ClockIcon size={14} />,
        onSelect: () => openDialog({ kind: "pause-left", slug }),
      },
    ];
  return [
    {
      label: t("pause.menu", { name }),
      icon: <PauseIcon size={14} />,
      onSelect: () => openDialog({ kind: "pause-bot", slug }),
    },
  ];
}
export const usePauseItems = (bot: Bot) => pauseItems(bot, usePauseOf(bot.slug));
