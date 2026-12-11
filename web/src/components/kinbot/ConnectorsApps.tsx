// Settings › Connectors › Apps (issue #82, part 1; "11 · Connectors", redrawn as "32 · Connectors" in #210). The Executor
// connection, set up here with no `.env`, and the apps it exposes as tiles: the account, the faces of the bots that use
// it. An app that needs the person goes up to the "Needs you" box instead. Adding an app and signing in to one are
// Executor's own flows (the Connect apps dialog); this page opens them where they belong.
import { clsx } from "clsx";
import {
  CheckIcon,
  ChevronRightIcon,
  CloudIcon,
  KeyRoundIcon,
  PlugIcon,
  PlusIcon,
  ServerIcon,
  UnplugIcon,
} from "../../icons";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../../lib/i18n";
import { executorApi, type ExecutorStatus } from "../../lib/executor";
import { appTint } from "../../lib/kinbot/connectApps";
import {
  appRows,
  connectedCount,
  connectedLine,
  executorLine,
  executorProblem,
  executorSetupApi,
  executorTitle,
  SetupFailure,
  type AppRow,
  type ExecutorSettings,
} from "../../lib/kinbot/connectors";
import { AppIcon } from "../AppIcon";
import { ConnectApps } from "../ConnectApps";
import { Pill } from "../ui";
import { executorDeniedNote } from "../../lib/kinbot/connectorsAdd";
import { useExecutorBots } from "./useExecutorBots";
import { BotsOn, Faces, GroupHead, Notice, StatusPill } from "./ConnectorParts";
import { Bone, BoneCard, BoneRow, Card, ErrorNote, Loading, Row, Tile, useRemembered } from "./finish";
import type { Bot } from "../../lib/types";
import type { NeedItem } from "./ConnectorsNeeds";
import { ExecutorCopies } from "./ExecutorCopies";
import { ExecutorSetup } from "./ExecutorSetup";
import { SettingBlock } from "./SettingRows";

type Loaded<T> = { value: T | null; error: string };

/** What the gateway says is set up. Re-read when the page comes back into view: a token may have been made in another tab. */
function useExecutorSettings() {
  const [state, setState] = useState<Loaded<ExecutorSettings>>({ value: null, error: "" });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const value = await executorSetupApi.get();
      if (mine === latest.current) setState({ value, error: "" });
    } catch (error) {
      if (mine === latest.current)
        setState((now) => ({
          value: now.value,
          error: error instanceof Error ? error.message : t("connectors.apps.loadExecutorFailed"),
        }));
    }
  }, []);
  useEffect(() => void reload(), [reload]);
  return {
    ...state,
    reload,
    replace: (value: ExecutorSettings) => {
      latest.current++;
      setState({ value, error: "" });
    },
  };
}

/** The apps Executor lists, while there is a token. Re-read when the window gets focus: a sign-in finishes in another tab. */
function useExecutorApps(active: boolean) {
  const [state, setState] = useState<{ status: ExecutorStatus | null; error: string; loading: boolean }>({
    status: null,
    error: "",
    loading: false,
  });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    setState((now) => ({ ...now, loading: true }));
    try {
      const status = await executorApi.status();
      if (mine === latest.current) setState({ status, error: "", loading: false });
    } catch (error) {
      if (mine === latest.current)
        setState((now) => ({
          ...now,
          error: error instanceof Error ? error.message : t("connectors.apps.loadFailed"),
          loading: false,
        }));
    }
  }, []);
  useEffect(() => {
    if (!active) {
      latest.current++;
      setState({ status: null, error: "", loading: false });
      return;
    }
    void reload();
    const again = () => document.visibilityState === "visible" && void reload();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [active, reload]);
  return { ...state, reload };
}

/**
 * Manage: first how it stands (connected, where, how many apps, which bots), as Updates opens on its version; then what is
 * saved, a row each, with the way to change it. A token set in `.env` can be replaced here but only removed there.
 */
function ManageExecutor({
  settings,
  connected,
  bots,
  botsLabel,
  onChooseBots,
  onReplace,
  onDisconnected,
}: {
  settings: ExecutorSettings;
  connected: number | null;
  bots: readonly Bot[];
  botsLabel: string;
  onChooseBots: () => void;
  onReplace: () => void;
  onDisconnected: (settings: ExecutorSettings) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const disconnect = async () => {
    setBusy(true);
    setFailure("");
    try {
      onDisconnected(await executorSetupApi.disconnect());
    } catch (error) {
      setFailure(error instanceof SetupFailure ? error.message : t("connectors.manage.disconnectFailed.text"));
      setBusy(false);
    }
  };
  const where = settings.organization || hostOf(settings.url) || executorTitle(settings);
  return (
    <div data-executor-manage className="kin-swap kin-cx-manage">
      <ul className="kin-cx-facts">
        <li>
          <span className="kin-cx-fact-mark" data-tone="good" aria-hidden="true">
            <CheckIcon size={13} />
          </span>
          {t("connectors.executor.connectedTo", { where })}
        </li>
        {connected !== null && (
          <li>
            <span className="kin-cx-fact-mark" aria-hidden="true">
              <PlugIcon size={13} />
            </span>
            {t("connectors.apps.countConnected", { count: connected })}
          </li>
        )}
        {botsLabel && (
          <li>
            <button
              type="button"
              className="kin-cx-fact-bots"
              onClick={onChooseBots}
              aria-label={t("connectors.executor.chooseBots", { label: botsLabel })}
            >
              <Faces bots={bots} size={20} />
              {t("connectors.manage.who", { label: botsLabel })}
              <ChevronRightIcon size={14} aria-hidden="true" />
            </button>
          </li>
        )}
      </ul>
      <div className="kin-cx-manage-rows">
        <Row
          lead={
            <Tile size={36}>
              <KeyRoundIcon size={17} />
            </Tile>
          }
          title={t("connectors.manage.token")}
          detail={
            settings.source === "app" ? (
              <span role="img" className="kin-cx-token" aria-label={t("connectors.manage.tokenHint")}>
                {settings.tokenHint}
              </span>
            ) : (
              t("connectors.manage.fromEnv")
            )
          }
          end={
            <Pill variant="soft" onClick={onReplace} disabled={busy} className="max-md:h-11">
              {settings.source === "app" ? t("connectors.manage.replace") : t("connectors.manage.useAnother")}
            </Pill>
          }
        />
        {settings.source === "app" && (
          <Row
            lead={
              <Tile size={36} tint="danger">
                <UnplugIcon size={17} />
              </Tile>
            }
            title={t("connectors.manage.disconnectGroup")}
            detail={t("connectors.manage.disconnectLine")}
            end={
              confirming ? undefined : (
                <Pill variant="soft" onClick={() => setConfirming(true)} className="max-md:h-11">
                  {t("connectors.manage.disconnect")}
                </Pill>
              )
            }
          />
        )}
      </div>
      {confirming && (
        <div
          role="group"
          aria-label={t("connectors.manage.disconnectGroup")}
          className="kin-swap kin-cx-confirm-box flex flex-wrap items-center gap-3 text-[13px]"
        >
          <span className="min-w-0 flex-1 basis-[240px]">
            {t("connectors.manage.confirm", {
              where:
                settings.backend === "cloud"
                  ? "app.executor.sh/account/tokens"
                  : t("connectors.manage.confirmSelfHosted"),
            })}
          </span>
          <Pill variant="danger" loading={busy} onClick={() => void disconnect()} className="max-md:h-11">
            {busy ? t("connectors.manage.disconnecting") : t("connectors.manage.disconnect")}
          </Pill>
          <Pill variant="ghost" onClick={() => setConfirming(false)} disabled={busy} className="max-md:h-11">
            {t("connectors.cancel")}
          </Pill>
        </div>
      )}
      {failure && (
        <Notice tone="bad" title={t("connectors.manage.disconnectFailed.title")}>
          {failure}
        </Notice>
      )}
    </div>
  );
}

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
};

type Dialog = { url?: string } | null;

/**
 * `addAsk` counts the phone's "Add a connector" asking for the Connect apps dialog: each new number opens it. `onNeeds`
 * tells the page which apps are waiting for the person, for the box at its top.
 */
export function ConnectorsApps({
  addAsk = 0,
  onNeeds,
  onKnown,
}: {
  addAsk?: number;
  onNeeds?: (items: NeedItem[]) => void;
  /** Called once the page knows which apps there are, or that it can't. */
  onKnown?: () => void;
} = {}) {
  const settings = useExecutorSettings();
  const ready = settings.value?.configured === true && settings.value.hasToken;
  const apps = useExecutorApps(ready);
  const [managing, setManaging] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [done, setDone] = useState<{ title: string; message: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const {
    getting,
    label: gettingLabel,
    known,
    denied,
    choose: chooseBots,
    dialog: botsDialog,
  } = useExecutorBots(ready);
  // A new ask opens the dialog (derived in render, not in an effect: the state follows the prop, nothing outside it).
  const [asked, setAsked] = useState(addAsk);
  if (addAsk !== asked) {
    setAsked(addAsk);
    if (addAsk > 0) setDialog({});
  }

  const saved = (next: ExecutorSettings, count: number) => {
    settings.replace(next);
    setDone(connectedLine(next, count));
    setReplacing(false);
    setManaging(false);
  };
  const toggleManage = () => {
    setManaging((now) => !now);
    setDone(null);
    setReplacing(false);
  };
  const closeDialog = () => {
    setDialog(null);
    void apps.reload();
  };

  const replaceToken = useCallback(() => {
    setManaging(true);
    setReplacing(true);
    requestAnimationFrame(() => document.querySelector("[data-executor-row]")?.scrollIntoView?.({ block: "start" }));
  }, []);
  const rows = useMemo(() => appRows(apps.status?.connections ?? []), [apps.status]);
  const current = settings.value;
  // The apps waiting for the person go to the box at the top of the page; the tiles are the ones that work.
  const problem = ready ? executorProblem(apps.error || apps.status?.error) : null;
  const rejected = problem?.kind === "token";
  const waiting = useMemo(() => {
    const replace: NeedItem[] =
      ready && rejected
        ? [
            {
              id: "executor:token",
              name: t("connectors.executor.name"),
              line: t("connectors.executor.tokenRejected"),
              icon: <KeyRoundIcon size={18} />,
              action: t("connectors.manage.replace"),
              main: true,
              run: replaceToken,
            },
          ]
        : [];
    const signIns =
      ready && current
        ? rows
            .filter((row) => row.action)
            .map((row): NeedItem => ({
              id: `app:${row.id}`,
              name: row.name,
              line: row.line,
              icon: <AppGlyph row={row} size={40} />,
              action: t("connectors.signIn"),
              main: true,
              run: () => setDialog({ url: appLink(current, row.id) }),
            }))
        : [];
    return [...replace, ...signIns];
  }, [ready, rejected, current, rows, replaceToken]);
  useEffect(() => onNeeds?.(waiting), [onNeeds, waiting]);
  useEffect(() => () => onNeeds?.([]), [onNeeds]);
  const tiles = rows.filter((row) => !row.action);
  const checking = ready && !apps.status && !apps.error;
  const sure = current ? !checking : !!settings.error;
  useEffect(() => {
    if (sure) onKnown?.();
  }, [sure, onKnown]);
  // How this part looked last time is how its shapes look until it is known.
  const tileCount = useRemembered("connectors.apps", sure && ready && apps.status ? tiles.length : undefined, 3);
  const setUp = useRemembered("connectors.ready", current ? (ready ? 1 : 0) : undefined, 1) > 0;

  let body: ReactNode = null;
  if (!current) {
    body = settings.error ? (
      <ErrorNote retry={t("connectors.tryAgain")} onRetry={() => void settings.reload()}>
        {t("connectors.apps.loadExecutorError", { error: settings.error })}
      </ErrorNote>
    ) : null;
  } else if (!ready) {
    body = (
      <Card className="overflow-hidden">
        <ExecutorSetup current={current} onSaved={saved} />
      </Card>
    );
  } else {
    const connected = apps.status && !apps.status.error ? connectedCount(apps.status.connections) : null;
    body = (
      <>
        {denied && (
          <div data-executor-denied className="mb-3">
            <Notice tone="warn" title={t("connectors.executor.denied.title")}>
              {executorDeniedNote()}
            </Notice>
          </div>
        )}
        {done && (
          <div className="mb-3">
            <Notice tone="good" title={done.title}>
              {done.message}
            </Notice>
          </div>
        )}
        <Loading loading={checking} label={t("connectors.apps.loading")} skeleton={<TilesShape count={tileCount} />}>
          {tiles.length > 0 && (
            <ul className="kin-cx-tiles">
              {tiles.map((row) => (
                <li
                  key={row.id}
                  data-app={row.id}
                  data-glow={appTint(row.name) ? "" : undefined}
                  style={appTint(row.name) ? ({ "--tint": appTint(row.name) } as React.CSSProperties) : undefined}
                  className="kin-cx-tile kf-card"
                >
                  <button
                    type="button"
                    aria-label={t("connectors.app.open", { name: row.name, line: row.line })}
                    onClick={() => setDialog({ url: appLink(current, row.id) })}
                    className="kin-cx-tile-open"
                  >
                    <span className="kin-cx-tile-top">
                      <AppGlyph row={row} />
                      <span
                        className="kin-cx-dot"
                        data-tone={row.tone === "good" ? "good" : "quiet"}
                        role="img"
                        aria-label={
                          row.tone === "good" ? t("connectors.status.connected") : t("connectors.app.unavailable")
                        }
                      />
                    </span>
                    <span className="kin-cx-tile-copy">
                      <span className="kin-cx-tile-name">{row.name}</span>
                      <span className="kin-cx-tile-line">{row.line}</span>
                    </span>
                    {known ? (
                      <BotsOn bots={getting} label={gettingLabel} className="kin-cx-tile-bots" />
                    ) : (
                      <span className="kin-cx-tile-bots shimmer-container">
                        <Bone width={92} height={10} radius={5} />
                      </span>
                    )}
                    <ChevronRightIcon size={18} aria-hidden="true" className="kin-cx-tile-chevron" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Loading>
        {!checking && apps.status && tiles.length === 0 && waiting.length === 0 && (
          <p className="kin-cx-empty">{t("connectors.apps.none")}</p>
        )}
        <button
          type="button"
          data-connect-app
          onClick={() => setDialog({})}
          data-press=""
          className="kin-cx-connect kf-card"
        >
          <span className="kin-cx-connect-peek" aria-hidden="true">
            {peekAt(rows.map((row) => row.name)).map((name) => (
              <AppIcon key={name} name={name} size={34} />
            ))}
            <span className="kin-cx-connect-plus">
              <PlusIcon size={16} />
            </span>
          </span>
          <span className="kin-cx-connect-copy">
            <span className="kin-cx-connect-title">{t("connectors.apps.connect")}</span>
            <span className="kin-cx-connect-line">{t("connectors.apps.connectLine")}</span>
          </span>
          <ChevronRightIcon size={18} aria-hidden="true" className="kin-cx-connect-chevron" />
        </button>

        <div
          data-glow=""
          data-tone={problem ? (problem.kind === "token" ? "danger" : "warn") : undefined}
          data-open={managing || replacing ? "" : undefined}
          style={{ "--tint": "var(--bot)" } as React.CSSProperties}
          className="kin-cx-exec kin-cx-card kf-card"
        >
          {problem && (
            <div className="border-b border-line px-4 py-3">
              <Notice
                tone={problem.kind === "token" ? "bad" : "warn"}
                title={
                  problem.kind === "token" ? t("connectors.executor.said.no") : t("connectors.executor.said.silent")
                }
              >
                {problem.text}
              </Notice>
            </div>
          )}
          <div data-executor-row className="flex items-center gap-3 px-4 py-3">
            {/* The whole left side opens Manage: on a phone it is the row, with the chevron, and the button is left out. */}
            <button
              type="button"
              aria-expanded={managing}
              aria-label={t("connectors.executor.manageLabel", { name: executorTitle(current) })}
              onClick={toggleManage}
              className="flex min-w-0 flex-1 items-center gap-3 text-left"
            >
              <Tile tint="bot" size={managing ? 48 : 38} className="kin-cx-exec-tile">
                {current.backend === "cloud" ? (
                  <CloudIcon size={managing ? 24 : 20} aria-hidden="true" />
                ) : (
                  <ServerIcon size={managing ? 24 : 20} aria-hidden="true" />
                )}
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="kin-cx-exec-title block text-[14px] font-semibold">{executorTitle(current)}</span>
                <span className="kin-cx-exec-line block text-[12.5px] leading-[17px] text-text-subtle max-md:hidden">
                  {executorLine(current, connected)}
                </span>
                <span className="kin-cx-exec-line block truncate text-[12.5px] text-text-subtle md:hidden">
                  {executorLine(current, connected, true)}
                </span>
              </span>
            </button>
            {gettingLabel && (
              <button
                type="button"
                data-choose-executor-bots
                aria-label={t("connectors.executor.chooseBots", { label: gettingLabel })}
                onClick={chooseBots}
                className="-mx-1.5 rounded-lg px-1.5 py-1 transition-[background,transform] hover:bg-active active:scale-[0.97] max-md:hidden"
              >
                <BotsOn bots={getting} label={gettingLabel} />
              </button>
            )}
            {problem ? (
              <StatusPill tone={problem.kind === "token" ? "bad" : "warn"}>
                {problem.kind === "token" ? t("connectors.executor.tokenRejected") : t("connectors.executor.silent")}
              </StatusPill>
            ) : checking ? (
              <StatusPill tone="quiet">{t("connectors.checking")}</StatusPill>
            ) : (
              <StatusPill tone="good">{t("connectors.status.connected")}</StatusPill>
            )}
            <Pill variant="soft" aria-expanded={managing} onClick={toggleManage} className="max-md:hidden">
              {t("connectors.manage.open")}
            </Pill>
            <ChevronRightIcon
              size={17}
              aria-hidden="true"
              className={clsx("shrink-0 text-text-subtle transition-transform md:hidden", managing && "rotate-90")}
            />
          </div>
          {managing && !replacing && (
            <ManageExecutor
              settings={current}
              connected={connected}
              bots={getting}
              botsLabel={gettingLabel}
              onChooseBots={chooseBots}
              onReplace={() => setReplacing(true)}
              onDisconnected={(next) => {
                settings.replace(next);
                setManaging(false);
                setDone(null);
              }}
            />
          )}
          {replacing && (
            <div className="border-t">
              <ExecutorSetup current={current} onSaved={saved} onCancel={() => setReplacing(false)} />
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <SettingBlock id="connectors.apps" bare>
      <GroupHead title={t("connectors.apps.title")}>{t("connectors.apps.subtitle")}</GroupHead>
      {/* Read again when the token changes: the one in use may be old now. */}
      {current && (
        <ExecutorCopies
          key={`${current.source}${current.tokenHint}`}
          settings={current}
          onReplace={ready ? replaceToken : undefined}
        />
      )}
      <Loading
        loading={!current && !settings.error}
        label={t("connectors.apps.loading")}
        skeleton={setUp ? <AppsShape tiles={tileCount} /> : <BoneCard height={330} meter={false} />}
      >
        {body}
      </Loading>
      {botsDialog}
      {dialog && <ConnectApps onClose={closeDialog} onBack={closeDialog} initialUrl={dialog.url} />}
    </SettingBlock>
  );
}

/** The shapes of the tiles, and of this whole part: the same boxes, so nothing moves when the apps arrive. */
function TilesShape({ count }: { count: number }) {
  if (!count) return null;
  return (
    <div className="kin-cx-tiles">
      {Array.from({ length: count }, (_, index) => (
        <Card key={index} className="kin-cx-tile">
          <div className="kin-cx-tile-open">
            <Bone width={46} height={46} radius={13} />
            <span className="flex h-10 flex-col justify-center gap-2.5">
              <Bone width={index % 2 ? 112 : 88} height={12} radius={6} />
              <Bone width={148} height={9} radius={5} />
            </span>
            <span className="kin-cx-tile-bots">
              <Bone width={92} height={10} radius={5} />
            </span>
          </div>
        </Card>
      ))}
    </div>
  );
}

function AppsShape({ tiles }: { tiles: number }) {
  return (
    <>
      <TilesShape count={tiles} />
      <div className="kin-cx-connect kf-card pointer-events-none">
        <Bone width={96} height={40} radius={12} className="shrink-0" />
        <span className="flex flex-col gap-2">
          <Bone width={132} height={12} radius={6} />
          <Bone width={208} height={9} radius={5} />
        </span>
      </div>
      <Card className="kin-cx-exec">
        <BoneRow lead="tile" end={96} />
      </Card>
    </>
  );
}

/** An app's logo: the same picture, from the same place, as in the Connect apps dialog (AppIcon). */
function AppGlyph({ row, size = 46 }: { row: Pick<AppRow, "name" | "app">; size?: number }): ReactNode {
  return <AppIcon name={row.name} src={row.app.icon} domain={row.app.domain} size={size} />;
}

/** A few apps a person often connects, not yet among theirs: they peek out of "Connect an app". */
// i18n-ok (apps' own names, as they write them)
const POPULAR = ["Google Drive", "Slack", "Notion", "Linear", "Trello", "Dropbox", "Figma"];
function peekAt(have: string[]) {
  const taken = new Set(have.map((name) => name.toLocaleLowerCase()));
  return POPULAR.filter((name) => !taken.has(name.toLocaleLowerCase())).slice(0, 3);
}

/** The app's page at Executor, which the Connect apps dialog opens straight on. */
function appLink(settings: ExecutorSettings, id: string): string | undefined {
  return settings.url ? `${settings.url.replace(/\/$/, "")}/apps/${encodeURIComponent(id)}` : undefined;
}
