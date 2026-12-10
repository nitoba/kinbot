// The Needs you card that names the bots whose connected apps were already approved without asking before that choice left the
// bots' own files (#197). A bot could have turned it on by itself, so the owner looks once: "Ask again" for a bot, or "Keep".
import { useState } from "react";
import { HandIcon, PlugIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { keepApprovals, useAutomaticBots } from "../../lib/kinbot/approvalNotice";
import type { Bot } from "../../lib/types";
import { toast, updateBot } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader } from "./RichCard";

const failed = (error: unknown) => toast(error instanceof Error ? error.message : t("needs.automatic.failed"));

export function ApprovalNoticeCard() {
  const bots = useAutomaticBots();
  const [busy, setBusy] = useState(false);
  if (!bots.length) return null;
  const keep = () => {
    setBusy(true);
    keepApprovals()
      .catch(failed)
      .finally(() => setBusy(false));
  };
  return (
    <RichCard tone="warn" data-kind="approvals" aria-label={t("needs.automatic.title", { count: bots.length })}>
      <RichHeader
        tile={
          <IconTile>
            <PlugIcon size={20} aria-hidden="true" />
          </IconTile>
        }
        title={t("needs.automatic.title", { count: bots.length })}
        subtitle={t("needs.automatic.why")}
      />
      <RichBody>
        <ul className="flex flex-col gap-1">
          {bots.map((bot) => (
            <BotRow key={bot.slug} bot={bot} />
          ))}
        </ul>
      </RichBody>
      <RichFooter hint={t("needs.automatic.hint")}>
        <Pill variant="ghost" loading={busy} disabled={busy} onClick={keep} className="rich-outline px-4">
          {t("needs.automatic.keep")}
        </Pill>
      </RichFooter>
    </RichCard>
  );
}

function BotRow({ bot }: { bot: Bot }) {
  const [busy, setBusy] = useState(false);
  const ask = () => {
    setBusy(true);
    updateBot(bot.slug, { executorApproval: "ask" })
      .then(() => toast(t("needs.automatic.asks", { bot: bot.name })))
      .catch((error: unknown) => {
        failed(error);
        setBusy(false);
      });
  };
  return (
    <li data-bot={bot.slug} className="kin-swap flex min-h-11 items-center gap-2.5">
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} state="idle" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13.5px] font-medium">{bot.name}</span>
        <span className="truncate text-[12px] text-text-subtle">{bot.slug}</span>
      </span>
      <Pill
        variant="soft"
        loading={busy}
        disabled={busy}
        onClick={ask}
        aria-label={t("needs.automatic.askFor", { bot: bot.name })}
        className="rich-go shrink-0 px-4 font-semibold max-md:h-11"
      >
        <HandIcon size={14} aria-hidden="true" /> {t("needs.automatic.ask")}
      </Pill>
    </li>
  );
}
