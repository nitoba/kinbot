// A bot's Details › Connected apps: the apps it can reach through Executor (their logos, one tap to Settings › Connectors),
// and Executor's own approval, which decides whether app writes wait for the bot. Not a T3 permission mode.
import { useEffect, useState } from "react";
import { BlocksIcon, ShieldCheckIcon, ZapIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { executorApi, type ExecutorApp } from "../../lib/executor";
import type { Bot } from "../../lib/types";
import { openBotApps, openSettings, toast, updateBot, useApp } from "../../store";
import { AppIcon } from "../AppIcon";
import { Switch } from "../ui";
import { Row, Rows, Tile } from "./finish";
import { isServerOwnerOnly, serverOwnerOnlyWords, useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";

export function DetailsApps({ bot }: { bot: Bot }) {
  const executorUrl = useApp((s) => s.executorUrl);
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<ExecutorApp[] | null>(null);
  useEffect(() => {
    if (!executorUrl) return;
    const request = new AbortController();
    executorApi.status(request.signal).then(
      (status) => setApps(status.connections.filter((app) => app.status === "connected")),
      () => setApps(null),
    );
    return () => request.abort();
  }, [executorUrl]);
  const personOnly = useServerOwnerOnly(); // automatic approval is the server owner's to turn on
  // ("Acesso fino") What this bot may do in each app, tool by tool.
  const tools = (
    <Row
      data-tool-access={bot.slug}
      lead={
        <Tile size={36}>
          <BlocksIcon size={17} />
        </Tile>
      }
      title={t("tools.open")}
      detail={t("tools.openDetail", { name: bot.name })}
      onClick={() => openBotApps(bot.slug)}
    />
  );
  if (!executorUrl) return <Rows className="kin-details-apps mb-5">{tools}</Rows>;
  const automatic = bot.executorApproval === "automatic";
  // Automatic approval is the server owner's to turn on; someone invited can only turn it off.
  const ownerOnly = personOnly && !automatic;
  const titleId = `connected-apps-title-${bot.slug}`;
  const noteId = `${titleId}-note`;
  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await updateBot(bot.slug, { executorApproval: on ? "automatic" : "ask" });
    } catch (error) {
      toast(
        isServerOwnerOnly(error)
          ? serverOwnerOnlyWords()
          : error instanceof Error
            ? error.message
            : t("details.appApprovalFailed"),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="details-connected-apps mb-5">
      <div className="mb-1.5 flex items-center px-1 text-[12.5px] text-muted">{t("details.connectedApps")}</div>
      <Rows className="kin-details-apps">
        {tools}
        {apps && apps.length > 0 && (
          <Row
            className="kin-details-apps-list"
            lead={
              <span className="kin-details-apps-logos" aria-hidden="true">
                {apps.slice(0, 3).map((app) => (
                  <AppIcon key={app.id} name={app.name} src={app.icon} domain={app.domain} size={30} />
                ))}
              </span>
            }
            title={apps.map((app) => app.name).join(", ")}
            detail={t("connectors.apps.countConnected", { count: apps.length })}
            onClick={() => openSettings("connectors")}
          />
        )}
        <Row
          lead={
            <Tile size={36} tint={automatic ? "warn" : undefined}>
              {automatic ? <ZapIcon size={17} /> : <ShieldCheckIcon size={17} />}
            </Tile>
          }
          title={<span id={titleId}>{t("details.autoApproval")}</span>}
          {...(ownerOnly ? { detail: serverOwnerOnlyWords() } : {})}
          end={
            <Switch
              checked={automatic}
              onChange={(on) => void change(on)}
              labelledBy={titleId}
              describedBy={noteId}
              busy={busy}
              disabled={busy || ownerOnly}
            />
          }
        />
        <p id={noteId} className="kin-details-apps-says">
          {t("details.newSessions")}
        </p>
        <p className="kin-details-apps-says" data-tone={automatic ? "warn" : undefined}>
          {automatic ? t("details.executorAll", { name: bot.name }) : t("details.executorAsks", { name: bot.name })}
        </p>
      </Rows>
    </div>
  );
}
