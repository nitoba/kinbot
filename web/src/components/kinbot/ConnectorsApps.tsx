// Settings › Connectors › Apps (issue #82, part 1; "11 · Connectors", redrawn as "32 · Connectors" in #210). The Executor
// connection, set up here with no `.env`, and the apps it exposes as tiles: the account, the faces of the bots that use
// it. An app that needs the person goes up to the "Needs you" box instead. Adding an app and signing in to one are
// Executor's own flows (the Connect apps dialog); this page opens them where they belong.
import { clsx } from "clsx";
import { BrandGithubIcon, ChevronRightIcon, CloudIcon, KeyRoundIcon, PlusIcon, ServerIcon } from "../../icons";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../../lib/i18n";
import { executorApi, type ExecutorStatus } from "../../lib/executor";
import { appTint } from "../../lib/kinbot/connectApps";
import {
  appRows,
  botsLabel,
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
import { toast, useApp } from "../../store";
import { AppIcon } from "../AppIcon";
import { ConnectApps } from "../ConnectApps";
import { Pill } from "../ui";
import {
  connectorBotsApi,
  executorBots,
  executorDeniedNote,
  executorExcept,
  type BotsChoice,
  type ConnectorBots,
} from "../../lib/kinbot/connectorsAdd";
import { ChooseBotsDialog } from "./BotChoice";
import { BotsOn, GroupHead, Notice, StatusPill, Tile } from "./ConnectorParts";
import { Bone, BoneCard, BoneRow, Card, ErrorNote, Loading, useRemembered } from "./finish";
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

/** Manage: what is saved, and the ways to change it. A token set in `.env` can be replaced here but only removed there. */
function ManageExecutor({
  settings,
  onReplace,
  onDisconnected,
}: {
  settings: ExecutorSettings;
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
  return (
    <div data-executor-manage className="kin-swap kin-cx-manage">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <span className="text-text-subtle">{t("connectors.manage.token")}</span>
        {settings.source === "app" ? (
          <span role="img" className="kin-cx-token" aria-label={t("connectors.manage.tokenHint")}>
            {settings.tokenHint}
          </span>
        ) : (
          <span className="text-text-subtle">{t("connectors.manage.fromEnv")}</span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Pill variant="soft" onClick={onReplace} disabled={busy} className="max-md:h-11">
            {settings.source === "app" ? t("connectors.manage.replace") : t("connectors.manage.useAnother")}
          </Pill>
          {settings.source === "app" && !confirming && (
            <Pill variant="soft" onClick={() => setConfirming(true)} className="max-md:h-11">
              {t("connectors.manage.disconnect")}
            </Pill>
          )}
        </span>
      </div>
      {confirming && (
        <div
          role="group"
          aria-label={t("connectors.manage.disconnectGroup")}
          className="kin-swap flex flex-wrap items-center gap-3 text-[13px]"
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
  const bots = useApp((state) => state.bots);
  const visible = useMemo(() => Object.values(bots).filter((bot) => !bot.hidden), [bots]);
  const settings = useExecutorSettings();
  const ready = settings.value?.configured === true && settings.value.hasToken;
  const apps = useExecutorApps(ready);
  const [managing, setManaging] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [done, setDone] = useState<{ title: string; message: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Which bots get Executor: the gateway keeps the ones that don't (a bot made later gets it). Executor can't narrow one app to some
  // bots with a personal token, so the choice is for Executor as a whole and every app row says the same.
  const [except, setExcept] = useState<string[]>([]);
  // The gateway can't read its own list (the file isn't a private file of yours): no bot gets Executor until a choice is saved.
  const [denied, setDenied] = useState(false);
  const [choosing, setChoosing] = useState(false);
  // Until the gateway says which bots don't get it, the page doesn't guess, and nothing can be saved over it.
  const [known, setKnown] = useState(false);
  const showBots = useCallback((value: ConnectorBots) => {
    setExcept(value.executor.except);
    setDenied(value.denied);
    setKnown(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    connectorBotsApi.get(request.signal).then(showBots, () => {});
    return () => request.abort();
  }, [ready, showBots]);
  const getting = useMemo(() => (denied ? [] : executorBots(visible, except)), [visible, except, denied]);
  const gettingLabel = known ? botsLabel(getting, visible.length) : "";
  const targets = useMemo(() => visible.map((bot) => ({ bot, projectId: bot.slug })), [visible]);
  /** Opens the choice on what the gateway holds now, never on what the page read a while ago. */
  const chooseBots = () =>
    void connectorBotsApi.get().then(
      (value) => {
        showBots(value);
        setChoosing(true);
      },
      () => toast(t("connectors.choice.failed.text")),
    );
  const saveBots = async (choice: BotsChoice) => {
    const shown = visible.map((bot) => bot.slug);
    const unshown = Object.values(bots).flatMap((bot) => (bot.hidden ? [bot.slug] : []));
    const next = await connectorBotsApi.setExecutorExcept(executorExcept(choice, shown, { except, denied, unshown }));
    setExcept(next.executor.except);
    setDenied(false);
  };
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
              icon: <AppGlyph row={row} />,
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
        <button type="button" data-connect-app onClick={() => setDialog({})} className="kin-cx-connect">
          <span className="kin-cx-connect-plus" aria-hidden="true">
            <PlusIcon size={20} />
          </span>
          <span className="kin-cx-connect-copy">
            <span className="kin-cx-connect-title">{t("connectors.apps.connect")}</span>
            <span className="kin-cx-connect-line">{t("connectors.apps.connectLine")}</span>
          </span>
          <ChevronRightIcon size={18} aria-hidden="true" className="shrink-0 text-text-subtle" />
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
              <Tile tint="bot">
                {current.backend === "cloud" ? (
                  <CloudIcon size={20} aria-hidden="true" />
                ) : (
                  <ServerIcon size={20} aria-hidden="true" />
                )}
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold">{executorTitle(current)}</span>
                <span className="block text-[12.5px] leading-[17px] text-text-subtle max-md:hidden">
                  {executorLine(current, connected)}
                </span>
                <span className="block truncate text-[12.5px] text-text-subtle md:hidden">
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
      {choosing && (
        <ChooseBotsDialog
          title={t("connectors.executor.chooseTitle")}
          targets={targets}
          initial={
            getting.length === visible.length
              ? { mode: "all" }
              : { mode: "some", slugs: getting.map((bot) => bot.slug) }
          }
          note={t("connectors.executor.chooseNote")}
          newBots={false}
          onSave={saveBots}
          onClose={() => setChoosing(false)}
        />
      )}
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
      <div className="kin-cx-connect pointer-events-none">
        <Bone width={44} height={44} radius={14} className="shrink-0" />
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

/** An app's logo on a tinted tile. GitHub's own mark is black, which a dark tile would hide: Kinbot's is drawn instead. */
function AppGlyph({ row }: { row: Pick<AppRow, "name" | "app"> }): ReactNode {
  const tint = appTint(row.name);
  return (
    <span className="kin-cx-app-glyph" style={tint ? ({ "--tile": tint } as React.CSSProperties) : undefined}>
      {/^github$/i.test(row.name) ? (
        <span data-app-name={row.name}>
          <BrandGithubIcon size={24} aria-hidden="true" />
        </span>
      ) : (
        <AppIcon name={row.name} src={row.app.icon} domain={row.app.domain} />
      )}
    </span>
  );
}

/** The app's page at Executor, which the Connect apps dialog opens straight on. */
function appLink(settings: ExecutorSettings, id: string): string | undefined {
  return settings.url ? `${settings.url.replace(/\/$/, "")}/apps/${encodeURIComponent(id)}` : undefined;
}
