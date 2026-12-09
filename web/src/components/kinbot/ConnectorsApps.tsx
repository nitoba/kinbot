// Settings › Connectors › Apps (issue #82, part 1; "11 · Connectors"). The Executor connection, set up here with no
// `.env`, and the apps it exposes: which are connected, which need signing in again, and which bots have them. Adding
// an app and signing in to one are Executor's own flows (the Connect apps dialog); this page opens them where they belong.
import { clsx } from "clsx";
import { ChevronRightIcon, PlusIcon } from "../../icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { executorApi, type ExecutorStatus } from "../../lib/executor";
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
  type ExecutorSettings,
} from "../../lib/kinbot/connectors";
import { useApp } from "../../store";
import { AppIcon } from "../AppIcon";
import { ConnectApps } from "../ConnectApps";
import { Pill } from "../ui";
import { EXECUTOR_DENIED_NOTE, connectorBotsApi, executorBots, type BotsChoice } from "../../lib/kinbot/connectorsAdd";
import { ChooseBotsDialog } from "./BotChoice";
import { BotsOn, GroupHead, Notice, RowSkeletons, StatusPill, Tile } from "./ConnectorParts";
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
          error: error instanceof Error ? error.message : "Couldn't load Executor",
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
          error: error instanceof Error ? error.message : "Couldn't load apps",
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
      setFailure(error instanceof SetupFailure ? error.message : "Couldn't disconnect. Try again.");
      setBusy(false);
    }
  };
  return (
    <div data-executor-manage className="kin-swap flex flex-col gap-3 border-b border-line bg-fill-1 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        <span className="text-text-subtle">Token</span>
        {settings.source === "app" ? (
          <span className="font-mono text-[12.5px]" aria-label="Saved token, last four characters">
            {settings.tokenHint}
          </span>
        ) : (
          <span className="text-text-subtle">Set in your .env file. Remove it there to disconnect.</span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <Pill variant="soft" onClick={onReplace} disabled={busy} className="max-md:h-11">
            {settings.source === "app" ? "Replace token" : "Use another token"}
          </Pill>
          {settings.source === "app" && !confirming && (
            <Pill variant="soft" onClick={() => setConfirming(true)} className="max-md:h-11">
              Disconnect
            </Pill>
          )}
        </span>
      </div>
      {confirming && (
        <div
          role="group"
          aria-label="Disconnect Executor"
          className="kin-swap flex flex-wrap items-center gap-3 text-[13px]"
        >
          <span className="min-w-0 flex-1 basis-[240px]">
            {`Bots lose their apps until you connect Executor again, and Kinbot forgets the token. Revoke it in Executor too (${
              settings.backend === "cloud" ? "app.executor.sh/account/tokens" : "Account › Tokens, in your Executor"
            }): until you do, the token still works anywhere else you used it. A chat that is running loses its apps at once, with no restart. If your .env has EXECUTOR_* settings, they apply again.`}
          </span>
          <Pill variant="danger" loading={busy} onClick={() => void disconnect()} className="max-md:h-11">
            {busy ? "Disconnecting…" : "Disconnect"}
          </Pill>
          <Pill variant="ghost" onClick={() => setConfirming(false)} disabled={busy} className="max-md:h-11">
            Cancel
          </Pill>
        </div>
      )}
      {failure && (
        <Notice tone="bad" title="Couldn't disconnect">
          {failure}
        </Notice>
      )}
    </div>
  );
}

type Dialog = { url?: string } | null;

/** `addAsk` counts the phone's "Add a connector" asking for the Connect apps dialog: each new number opens it. */
export function ConnectorsApps({ addAsk = 0 }: { addAsk?: number } = {}) {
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
  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    connectorBotsApi.get(request.signal).then(
      (value) => {
        setExcept(value.executor.except);
        setDenied(value.denied);
      },
      () => {},
    );
    return () => request.abort();
  }, [ready]);
  const getting = useMemo(() => (denied ? [] : executorBots(visible, except)), [visible, except, denied]);
  const gettingLabel = botsLabel(getting, visible.length);
  const targets = useMemo(() => visible.map((bot) => ({ bot, projectId: bot.slug })), [visible]);
  const saveBots = async (choice: BotsChoice) => {
    const on = choice.mode === "all" ? visible.map((bot) => bot.slug) : choice.slugs;
    const next = await connectorBotsApi.setExecutorExcept(
      visible.map((bot) => bot.slug).filter((slug) => !on.includes(slug)),
    );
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

  let body;
  if (!settings.value) {
    body = settings.error ? (
      <div className="flex flex-wrap items-center gap-3 px-4 py-4 text-[13px]">
        <span role="alert" className="min-w-0 flex-1 text-danger-text">
          Couldn't load Executor: {settings.error}
        </span>
        <Pill variant="soft" onClick={() => void settings.reload()}>
          Try again
        </Pill>
      </div>
    ) : (
      <RowSkeletons rows={3} label="Loading apps" />
    );
  } else if (!ready) {
    body = <ExecutorSetup current={settings.value} onSaved={saved} />;
  } else {
    const current = settings.value;
    const rows = appRows(apps.status?.connections ?? []);
    const problem = executorProblem(apps.error || apps.status?.error);
    const connected = apps.status && !apps.status.error ? connectedCount(apps.status.connections) : null;
    body = (
      <>
        {denied && (
          <div data-executor-denied className="border-b border-line px-4 py-3">
            <Notice tone="warn" title="Bots don't have Executor right now">
              {EXECUTOR_DENIED_NOTE}
            </Notice>
          </div>
        )}
        {done && (
          <div className="border-b border-line px-4 py-3">
            <Notice tone="good" title={done.title}>
              {done.message}
            </Notice>
          </div>
        )}
        <div data-executor-row className="flex items-center gap-3 border-b border-line px-4 py-3.5">
          {/* The whole left side opens Manage: on a phone it is the row, with the chevron, and the button is left out. */}
          <button
            type="button"
            aria-expanded={managing}
            aria-label={`${executorTitle(current)}: manage`}
            onClick={toggleManage}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <Tile light>E</Tile>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold">{executorTitle(current)}</span>
              <span className="block truncate text-[12.5px] text-text-subtle max-md:hidden">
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
              aria-label={`Choose which bots get Executor: ${gettingLabel}`}
              onClick={() => setChoosing(true)}
              className="-mx-1.5 rounded-lg px-1.5 py-1 transition-[background,transform] hover:bg-active active:scale-[0.97] max-md:hidden"
            >
              <BotsOn bots={getting} label={gettingLabel} />
            </button>
          )}
          {problem ? (
            <StatusPill tone={problem.kind === "token" ? "bad" : "warn"}>
              {problem.kind === "token" ? "Token rejected" : "Not answering"}
            </StatusPill>
          ) : apps.loading && !apps.status ? (
            <StatusPill tone="quiet">Checking…</StatusPill>
          ) : (
            <StatusPill tone="good">Connected</StatusPill>
          )}
          <Pill variant="soft" aria-expanded={managing} onClick={toggleManage} className="max-md:hidden">
            Manage
          </Pill>
          <ChevronRightIcon
            size={17}
            aria-hidden="true"
            className={clsx("shrink-0 text-text-subtle transition-transform md:hidden", managing && "rotate-90")}
          />
        </div>
        {problem && (
          <div className="border-b border-line px-4 py-3">
            <Notice
              tone={problem.kind === "token" ? "bad" : "warn"}
              title={problem.kind === "token" ? "Executor said no" : "Executor isn't answering"}
            >
              {problem.text}
            </Notice>
          </div>
        )}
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
          <div className="border-b border-line bg-fill-1">
            <ExecutorSetup current={current} onSaved={saved} onCancel={() => setReplacing(false)} />
          </div>
        )}
        {apps.loading && !apps.status ? (
          <RowSkeletons rows={2} label="Loading apps" />
        ) : (
          rows.map((row) => (
            <div
              key={row.id}
              data-app={row.id}
              data-needs={row.tone === "warn" || undefined}
              className="kin-conn-row flex items-center gap-3 border-b border-line px-4 py-3 hover:bg-hover active:bg-active"
            >
              <button
                type="button"
                aria-label={`${row.name}: ${row.line}`}
                onClick={() => setDialog({ url: appLink(current, row.id) })}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <AppIcon name={row.name} src={row.app.icon} domain={row.app.domain} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{row.name}</span>
                  <span
                    className={clsx(
                      "block truncate text-[12.5px]",
                      row.tone === "warn" ? "text-warn-text" : "text-text-subtle",
                    )}
                  >
                    {row.line}
                  </span>
                </span>
              </button>
              <BotsOn bots={getting} label={gettingLabel} className="max-md:hidden" />
              {row.pill && <StatusPill tone="warn">{row.pill}</StatusPill>}
              {row.action && (
                <Pill
                  onClick={() => setDialog({ url: appLink(current, row.id) })}
                  aria-label={`${row.action} to ${row.name}`}
                  className="max-md:hidden"
                >
                  {row.action}
                </Pill>
              )}
              <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle md:hidden" />
            </div>
          ))
        )}
        {!apps.loading && apps.status && rows.length === 0 && (
          <p className="border-b border-line px-4 py-3.5 text-[13px] text-text-subtle">
            No apps yet. Connect one to give your bots its tools.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Pill variant="soft" onClick={() => setDialog({})} className="max-md:h-11">
            <PlusIcon size={14} aria-hidden="true" /> Connect an app
          </Pill>
          <span className="text-[12.5px] text-text-subtle">Gmail, Calendar, Drive, Slack, Linear and more</span>
        </div>
      </>
    );
  }

  return (
    <SettingBlock id="connectors.apps" bare>
      <GroupHead title="Apps">
        Your accounts, through Executor. It keeps the logins; bots never see your passwords.
      </GroupHead>
      <div className="settings-card overflow-hidden rounded-[16px]">{body}</div>
      {choosing && (
        <ChooseBotsDialog
          title="Which bots get Executor"
          targets={targets}
          initial={
            except.length === 0 && !denied ? { mode: "all" } : { mode: "some", slugs: getting.map((bot) => bot.slug) }
          }
          note="Executor connects all your apps at once: a bot gets every app or none. A personal token can't narrow one app to some bots. Bots made later get Executor."
          onSave={saveBots}
          onClose={() => setChoosing(false)}
        />
      )}
      {dialog && <ConnectApps onClose={closeDialog} onBack={closeDialog} initialUrl={dialog.url} />}
    </SettingBlock>
  );
}

/** The app's page at Executor, which the Connect apps dialog opens straight on. */
function appLink(settings: ExecutorSettings, id: string): string | undefined {
  return settings.url ? `${settings.url.replace(/\/$/, "")}/apps/${encodeURIComponent(id)}` : undefined;
}
