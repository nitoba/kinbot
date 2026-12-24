// Settings › Connectors for somebody whose role manages connectors: the organization's apps as the owner's tiles, the accounts in use,
// the bots in reach that use them, and the owner's own dialog to connect one, sign in again or take an account away. What holds the
// apps (Executor: its address, its token) and the tools bots run (MCP servers) are the server owner's.
import { useState } from "react";
import { ChevronRightIcon, LockIcon, PlugIcon, PlusIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import { appTint } from "../../../lib/kinbot/connectApps";
import { botOfRole } from "../../../lib/kinbot/people/roleRoutines";
import { useRoleView } from "../../../lib/kinbot/people/useRoleView";
import type { RoleApp, RoleConnectorsView } from "../../../../../shared/role-connectors.mts";
import { AppIcon } from "../../AppIcon";
import { ConnectApps } from "../../ConnectApps";
import { Pill } from "../../ui";
import { Faces, StatusPill } from "../ConnectorParts";
import { BoneRows, Empty, Loading, Row, Rows, Section } from "../finish";
import { PageFailed } from "./PageFailed";

const lineOf = (app: RoleApp) =>
  app.accounts.length
    ? fmt.list(app.accounts)
    : t(
        app.status === "ready"
          ? "roleConnectors.noSignIn"
          : app.status === "unknown"
            ? "roleConnectors.unknown"
            : "roleConnectors.noAccount",
      );

export function RoleConnectorsSection() {
  const { view, failed, reload } = useRoleView<RoleConnectorsView>("/connectors");
  const [dialog, setDialog] = useState<{ app?: string } | null>(null);
  if (failed) return <PageFailed onRetry={() => void reload()} />;
  const close = () => {
    setDialog(null);
    void reload();
  };
  return (
    <Loading loading={!view} label={t("roleConnectors.loading")} skeleton={<BoneRows rows={3} />}>
      {view && view.state !== "ready" && (
        <div className="kf-card" data-state={view.state}>
          <Empty
            {...(view.state === "silent"
              ? { mood: "surprised" as const }
              : { art: view.state === "shared" ? <LockIcon size={34} /> : <PlugIcon size={34} /> })}
            title={t(`roleConnectors.${view.state}.title`)}
            action={
              view.state === "silent" && (
                <Pill variant="soft" className="max-md:h-11" onClick={() => void reload()}>
                  {t("rolePage.tryAgain")}
                </Pill>
              )
            }
          >
            {t(`roleConnectors.${view.state}.text`)}
          </Empty>
        </div>
      )}
      {view?.state === "ready" && (
        <div className="kin-cx" data-kin-trusted="">
          {view.apps.length === 0 ? (
            <div className="kf-card">
              <Empty
                mood="curious"
                title={t("roleConnectors.empty.title")}
                action={
                  <Pill className="max-md:h-11" onClick={() => setDialog({})}>
                    <PlusIcon size={14} aria-hidden="true" /> {t("roleConnectors.connect")}
                  </Pill>
                }
              >
                {t("roleConnectors.empty.text")}
              </Empty>
            </div>
          ) : (
            <Section
              title={t("roleConnectors.apps")}
              action={
                <Pill className="max-md:h-11" onClick={() => setDialog({})}>
                  <PlusIcon size={14} aria-hidden="true" /> {t("roleConnectors.connect")}
                </Pill>
              }
            >
              <ul className="kin-cx-tiles">
                {view.apps.map((app) => (
                  <Tile key={app.id} app={app} onOpen={() => setDialog({ app: app.id })} />
                ))}
              </ul>
            </Section>
          )}
          {view.apps.length > 0 && <Users view={view} />}
        </div>
      )}
      {dialog && <ConnectApps onClose={close} onBack={close} {...(dialog.app ? { initialApp: dialog.app } : {})} />}
    </Loading>
  );
}

/** An app as the owner's page draws it. */
function Tile({ app, onOpen }: { app: RoleApp; onOpen: () => void }) {
  const tint = appTint(app.name);
  const waits = app.again
    ? t("roleConnectors.again")
    : app.status === "needs-connection"
      ? t("roleConnectors.signIn")
      : null;
  return (
    <li
      data-app={app.id}
      data-glow={tint ? "" : undefined}
      style={tint ? ({ "--tint": tint } as React.CSSProperties) : undefined}
      className="kin-cx-tile kf-card"
    >
      <button
        type="button"
        aria-label={`${t("roleConnectors.open", { app: app.name })} · ${lineOf(app)}`}
        onClick={onOpen}
        className="kin-cx-tile-open"
      >
        <span className="kin-cx-tile-top">
          <AppIcon name={app.name} src={app.icon} domain={app.domain} size={46} />
          {waits ? (
            <span className="max-md:hidden">
              <StatusPill tone="warn">{waits}</StatusPill>
            </span>
          ) : (
            <span
              className="kin-cx-dot"
              data-tone={app.status === "unknown" ? "quiet" : "good"}
              role="img"
              aria-label={t(app.status === "unknown" ? "connectors.app.unavailable" : "connectors.status.connected")}
            />
          )}
        </span>
        <span className="kin-cx-tile-copy">
          <span className="kin-cx-tile-name">{app.name}</span>
          <span className="kin-cx-tile-line max-md:hidden">{lineOf(app)}</span>
          {/* A row on a phone has no room for the pill: the line says it. */}
          <span className={waits ? "kin-cx-tile-line text-warn-text md:hidden" : "kin-cx-tile-line md:hidden"}>
            {waits ?? lineOf(app)}
          </span>
        </span>
        <ChevronRightIcon size={18} aria-hidden="true" className="kin-cx-tile-chevron" />
      </button>
    </li>
  );
}

function Users({ view }: { view: RoleConnectorsView }) {
  return (
    <Section title={t("roleConnectors.bots")}>
      <Rows>
        <Row
          lead={view.bots.length ? <Faces bots={view.bots.map(botOfRole)} size={28} /> : undefined}
          title={view.bots.length ? fmt.list(view.bots.map(({ name }) => name)) : t("roleConnectors.noBots")}
          detail={view.moreBots ? t("roleConnectors.more", { count: view.moreBots }) : undefined}
        />
      </Rows>
    </Section>
  );
}
