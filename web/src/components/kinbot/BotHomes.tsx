// The Needs you card that names the bots whose conversation Kinbot isn't sure of (#237): what a bot's level and rules reach is that
// conversation, so the owner says which it is, or starts another.
import { useState } from "react";
import { BotIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { remakeBotHomes, settleBotHome, useLostBots } from "../../lib/kinbot/botHomes";
import type { Bot } from "../../lib/types";
import { toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { IconTile, RichBody, RichCard, RichHeader } from "./RichCard";

/** What is wrong, in words. `machine`: the other machine it may be on, when it is another one. */
function problemText(
  { homeProblem, homeTitle, mainThreadId }: Bot,
  machine: { label: string | null; off: boolean } | null,
): string {
  const on = machine ? (machine.label ?? t("needs.homes.otherMachine")) : "";
  switch (homeProblem) {
    case "project":
      return t("needs.homes.project");
    case "thread":
      return t("needs.homes.thread");
    case "taken":
      return t("needs.homes.taken", { machine: on });
    case "confirm":
      if (mainThreadId) {
        if (!machine?.label) return t("needs.homes.moved");
        return homeTitle
          ? t("needs.homes.movedTo", { machine: on, title: homeTitle })
          : t("needs.homes.movedToUntitled", { machine: on });
      }
      if (machine)
        return homeTitle
          ? t("needs.homes.confirmOn", { title: homeTitle, machine: on })
          : t("needs.homes.confirmUntitledOn", { machine: on });
      return homeTitle ? t("needs.homes.confirm", { title: homeTitle }) : t("needs.homes.confirmUntitled");
    default:
      return machine?.off ? t("needs.homes.off", { machine: on }) : t("needs.homes.waiting");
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
          {bots
            .filter(({ homeProblem }) => homeProblem !== "unreadable")
            .map((bot) => (
              <HomeRow key={bot.slug} bot={bot} />
            ))}
        </ul>
        {bots.some(({ homeProblem }) => homeProblem === "unreadable") ? <Remake /> : null}
      </RichBody>
    </RichCard>
  );
}

/** The gateway's own list can't be read, so it is about every bot at once. */
function Remake() {
  const [busy, setBusy] = useState(false);
  const remake = () => {
    setBusy(true);
    remakeBotHomes()
      .catch((error: unknown) => toast(error instanceof Error ? error.message : t("needs.homes.failed")))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-[13.5px] leading-5 text-muted">{t("needs.homes.unreadable")}</p>
      <Pill
        variant="soft"
        loading={busy}
        disabled={busy}
        onClick={remake}
        className="rich-go px-4 font-semibold max-md:h-11"
      >
        {t("needs.homes.remake")}
      </Pill>
    </div>
  );
}

/** The second step: a click on "Start a new conversation" leaves the bot's old one behind. */
function NewConfirm({ bot, onClose, onGo }: { bot: Bot; onClose: () => void; onGo: () => void }) {
  const heading = t("needs.homes.newAsk", { bot: bot.name });
  return (
    <Modal label={heading} onClose={onClose} className="w-[min(440px,calc(var(--screen-w)*0.94))]">
      <div className="p-5">
        <h2 className="font-display text-[15px] leading-5 font-semibold break-words">{heading}</h2>
        <p className="mt-2 text-[13.5px] leading-6 text-muted">{t("needs.homes.newBody")}</p>
      </div>
      <ModalFooter>
        <Pill variant="soft" onClick={onClose}>
          {t("needs.homes.newCancel")}
        </Pill>
        <Pill onClick={onGo}>{t("needs.homes.new")}</Pill>
      </ModalFooter>
    </Modal>
  );
}

function HomeRow({ bot }: { bot: Bot }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const { homeProblem, homeMachine, mainThreadId } = bot;
  const found = useApp((state) => state.machines?.find(({ environmentId }) => environmentId === homeMachine));
  const machine =
    homeMachine && !found?.local ? { label: found?.label ?? null, off: found?.status !== "online" } : null;
  const choose = (choice: "check" | "keep" | "new") => {
    setAsking(false);
    setBusy(choice);
    settleBotHome(bot.slug, choice)
      .then(() => {
        if (choice === "check" && useApp.getState().bots[bot.slug]?.homeProblem) toast(t("needs.homes.same"));
      })
      .catch((error: unknown) => toast(error instanceof Error ? error.message : t("needs.homes.failed")))
      .finally(() => setBusy(null));
  };
  const asksOwner = !!homeProblem && homeProblem !== "waiting";
  return (
    <li data-bot={bot.slug} className="kin-swap flex flex-col gap-2">
      <div className="flex min-h-11 items-center gap-2.5">
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={28} state="idle" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px] font-medium">{bot.name}</span>
          <span className="text-[12px] text-text-subtle [overflow-wrap:anywhere]">{problemText(bot, machine)}</span>
        </span>
      </div>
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
            onClick={() => (mainThreadId ? choose("new") : setAsking(true))}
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
      {asking ? <NewConfirm bot={bot} onClose={() => setAsking(false)} onGo={() => choose("new")} /> : null}
    </li>
  );
}
