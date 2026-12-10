// The Needs you card that names the bots whose conversation Kinbot isn't sure of (#237): what a bot's level and rules reach is that
// conversation, so the owner says which it is, or starts another.
import { useState } from "react";
import { BotIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { settleBotHome, useLostBots } from "../../lib/kinbot/botHomes";
import type { Bot } from "../../lib/types";
import { toast } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { IconTile, RichBody, RichCard, RichHeader } from "./RichCard";

function problemText({ homeProblem, homeTitle, mainThreadId }: Bot): string {
  switch (homeProblem) {
    case "project":
      return t("needs.homes.project");
    case "thread":
      return t("needs.homes.thread");
    case "confirm":
      if (mainThreadId) return t("needs.homes.moved");
      return homeTitle ? t("needs.homes.confirm", { title: homeTitle }) : t("needs.homes.confirmUntitled");
    case "waiting":
      return t("needs.homes.waiting");
    default:
      return t("needs.homes.unreadable");
  }
}

export function BotHomesCard() {
  const bots = useLostBots();
  if (!bots.length) return null;
  const title = t("needs.homes.title", { count: bots.length });
  return (
    <RichCard tone="warn" data-kind="homes" aria-label={title}>
      <RichHeader
        tile={
          <IconTile>
            <BotIcon size={20} aria-hidden="true" />
          </IconTile>
        }
        title={title}
        subtitle={t("needs.homes.why")}
      />
      <RichBody>
        <ul className="flex flex-col gap-3">
          {bots.map((bot) => (
            <HomeRow key={bot.slug} bot={bot} />
          ))}
        </ul>
      </RichBody>
    </RichCard>
  );
}

function HomeRow({ bot }: { bot: Bot }) {
  const [busy, setBusy] = useState<string | null>(null);
  const { homeProblem, mainThreadId } = bot;
  const choose = (choice: "check" | "keep" | "new") => {
    setBusy(choice);
    settleBotHome(bot.slug, choice)
      .catch((error: unknown) => toast(error instanceof Error ? error.message : t("needs.homes.failed")))
      .finally(() => setBusy(null));
  };
  const asksOwner = homeProblem === "project" || homeProblem === "thread" || homeProblem === "confirm";
  return (
    <li data-bot={bot.slug} className="kin-swap flex flex-col gap-2">
      <div className="flex min-h-11 items-center gap-2.5">
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} state="idle" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-medium">{bot.name}</span>
          <span className="text-[12px] text-text-subtle [overflow-wrap:anywhere]">{problemText(bot)}</span>
        </span>
      </div>
      {homeProblem === "unreadable" ? null : (
        <div className="flex flex-wrap gap-2">
          {homeProblem === "confirm" ? (
            <Pill
              variant="soft"
              loading={busy === "keep"}
              disabled={!!busy}
              onClick={() => choose("keep")}
              aria-label={t("needs.homes.useFor", { bot: bot.name })}
              className="rich-go px-4 font-semibold max-md:h-11"
            >
              {t("needs.homes.use")}
            </Pill>
          ) : null}
          {asksOwner ? (
            <Pill
              variant="ghost"
              loading={busy === "new"}
              disabled={!!busy}
              onClick={() => choose("new")}
              aria-label={t(mainThreadId ? "needs.homes.stayFor" : "needs.homes.newFor", { bot: bot.name })}
              className="rich-outline px-4 max-md:h-11"
            >
              {t(mainThreadId ? "needs.homes.stay" : "needs.homes.new")}
            </Pill>
          ) : null}
          <Pill
            variant="ghost"
            loading={busy === "check"}
            disabled={!!busy}
            onClick={() => choose("check")}
            aria-label={t("needs.homes.checkFor", { bot: bot.name })}
            className="rich-outline px-4 max-md:h-11"
          >
            {t("needs.homes.check")}
          </Pill>
        </div>
      )}
    </li>
  );
}
