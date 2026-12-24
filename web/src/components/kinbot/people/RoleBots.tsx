// Settings › Bots for somebody whose role manages bots: the bots it manages and, one at a time, who it is, when it asks, its apps
// (the owner's own page) and, for a role that also deletes, deleting it. The rest of a bot (its model, its instructions, its
// conversations and memory, where it runs) is the server owner's and has no place here.
import { useState } from "react";
import { ChevronLeftIcon, PlugIcon, TrashIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { loadRoleBots, useRoleBotsPage } from "../../../lib/kinbot/people/roleBots";
import type { Bot } from "../../../lib/types";
import { fmt } from "../../../lib/i18n";
import { openDialog, toast, updateBot, useApp } from "../../../store";
import type { ManagedBot } from "../../../../../shared/role-bots.mts";
import { Avatar } from "../../Avatar";
import { Pill } from "../../ui";
import { AccessRow } from "../AccessLevel";
import { BotAppsPage } from "../BotApps";
import { DeleteBotDialog } from "../DeleteBot";
import { BoneRows, Empty, Loading, Note, Row, Rows, Section, Tile } from "../finish";
import { PageFailed } from "./PageFailed";

const openBot = (settingsBot: string | null) => useApp.setState({ settingsBot });

export function RoleBotsSection() {
  const { view, failed } = useRoleBotsPage();
  const slug = useApp((state) => state.settingsBot);
  const dialog = useApp((state) => state.dialog);
  const bot = useApp((state) => (slug ? state.bots[slug] : undefined));
  const [apps, setApps] = useState(false);
  if (failed && !view) return <PageFailed onRetry={() => void loadRoleBots()} />;
  const facts = view?.bots.find((one) => one.slug === slug);
  return (
    <Loading loading={!view} label={t("roleBots.loading")} skeleton={<BoneRows rows={3} />}>
      {bot && facts ? (
        apps ? (
          <BotAppsPage slug={bot.slug} onBack={() => setApps(false)} />
        ) : (
          <OneBot key={bot.slug} bot={bot} facts={facts} onApps={() => setApps(true)} />
        )
      ) : (
        view && (
          <>
            {slug && (
              <Note tone="warn" data-testid="bot-gone" className="mb-4">
                {t("roleBots.gone")}
              </Note>
            )}
            <BotList bots={view.bots} hidden={view.hidden} />
          </>
        )
      )}
      {typeof dialog === "object" && dialog?.kind === "delete-bot" && <DeleteBotDialog slug={dialog.slug} />}
    </Loading>
  );
}

function BotList({ bots, hidden }: { bots: ManagedBot[]; hidden: number }) {
  return (
    <>
      {bots.length === 0 ? (
        <div className="kf-card">
          <Empty mood="curious" title={t("roleBots.empty.title")}>
            {t("roleBots.empty.text")}
          </Empty>
        </div>
      ) : (
        <Rows>
          {bots.map((bot) => (
            <Row
              key={bot.slug}
              data-bot={bot.slug}
              style={botTokens(bot.color ?? "teal")}
              className="kin-bot-row"
              aria-label={t("roleBots.open", { bot: bot.name })}
              onClick={() => openBot(bot.slug)}
              lead={
                <Avatar
                  shape={bot.shape ?? "sphere"}
                  color={bot.color ?? "teal"}
                  picture={bot.avatarImage}
                  size={40}
                  state="idle"
                />
              }
              title={<span className="truncate text-bot-text">{bot.name}</span>}
              detail={[bot.label, bot.rooms.length ? fmt.list(bot.rooms) : t("roleBots.noRooms")]
                .filter(Boolean)
                .join(" · ")}
            />
          ))}
        </Rows>
      )}
      {hidden > 0 && (
        <p data-testid="bots-hidden" className="px-1.5 pt-4 text-[12px] text-muted">
          {t("roleBots.hidden", { count: hidden })}
        </p>
      )}
    </>
  );
}

function OneBot({ bot, facts, onApps }: { bot: Bot; facts: ManagedBot; onApps: () => void }) {
  return (
    <div className="people-set" style={botTokens(bot.color)} data-kin-trusted="">
      <nav aria-label={t("tools.breadcrumb")} className="kin-ta-crumbs">
        <button type="button" onClick={() => openBot(null)}>
          <ChevronLeftIcon size={15} aria-hidden="true" />
          {t("roleBots.back")}
        </button>
        <span aria-hidden="true">›</span>
        <span>{bot.name}</span>
      </nav>
      <Look key={`${bot.name}\n${bot.label}`} bot={bot} />
      <Section title={t("roleBots.level")} hint={t("roleBots.levelHint")}>
        <Rows>
          <AccessRow bot={bot} plain />
        </Rows>
      </Section>
      <Section title={t("roleBots.apps")}>
        <Rows>
          <Row
            lead={
              <Tile>
                <PlugIcon size={19} />
              </Tile>
            }
            title={t("roleBots.apps")}
            detail={t("roleBots.appsText")}
            onClick={onApps}
          />
        </Rows>
      </Section>
      {facts.mayDelete && (
        <Section title={t("roleBots.danger")}>
          <Rows>
            <Row
              title={t("roleBots.delete", { bot: bot.name })}
              detail={t("roleBots.deleteText")}
              end={
                <Pill
                  variant="danger"
                  className="max-md:h-11"
                  onClick={() => openDialog({ kind: "delete-bot", slug: bot.slug })}
                >
                  <TrashIcon size={14} aria-hidden="true" /> {t("words.delete")}
                </Pill>
              }
            />
          </Rows>
        </Section>
      )}
    </div>
  );
}

/** Its name and what it does, saved together. */
function Look({ bot }: { bot: Bot }) {
  const [name, setName] = useState(bot.name);
  const [label, setLabel] = useState(bot.label);
  const [busy, setBusy] = useState(false);
  const patch = {
    ...(name.trim() === bot.name ? {} : { name: name.trim() }),
    ...(label.trim() === bot.label ? {} : { label: label.trim() }),
  };
  const changed = Object.keys(patch).length > 0;
  return (
    <Section title={t("roleBots.look")}>
      <form
        className="kf-card flex items-start gap-5 p-5 max-md:flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (!changed || !name.trim() || busy) return;
          setBusy(true);
          Promise.resolve(updateBot(bot.slug, patch))
            .then(() => toast(t("roleBots.saved", { bot: name.trim() })))
            .catch((error: Error) => toast(error.message))
            .finally(() => setBusy(false));
        }}
      >
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={72}
          state="happy"
        />
        <div className="flex w-full min-w-0 flex-1 flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-[12.5px] font-medium text-muted">
            {t("roleBots.name")}
            <input
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
              className="kf-input text-[14px] text-fg max-md:h-12 max-md:text-[16px]"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-[12.5px] font-medium text-muted">
            {t("roleBots.label")}
            <input
              value={label}
              maxLength={80}
              onChange={(event) => setLabel(event.target.value)}
              className="kf-input text-[14px] text-fg max-md:h-12 max-md:text-[16px]"
            />
          </label>
          <span className="flex justify-end">
            <Pill type="submit" loading={busy} disabled={!changed || !name.trim()} className="max-md:h-11">
              {t("roleBots.save")}
            </Pill>
          </span>
        </div>
      </form>
    </Section>
  );
}
