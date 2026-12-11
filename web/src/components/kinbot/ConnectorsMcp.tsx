// Settings › Connectors › Tools (issue #82, part 1; "11 · Connectors", redrawn as "32 · Connectors" in #210). "MCP servers"
// are called Tools here: each row says where it runs, which bots use it and whether it is ready. The technical part, the
// MCP command or address, shows only when a row is opened (with Edit and Remove). A tool that needs the person (a key it
// lacks, a sign-in) is in the "Needs you" box too. Adding, signing in, copying one from another machine and syncing are
// the same flows as before (`McpServers.tsx`); this file draws the rows.
//
// `onAdd` opens the add dialog (Import, Popular, Paste JSON, By hand: ./AddMcpDialog.tsx); a row's faces open the choice of bots
// (./BotChoice.tsx). `statusOf` is the one place a row's status is worked out.
import { clsx } from "clsx";
import {
  ChevronRightIcon,
  DatabaseIcon,
  FolderIcon,
  GlobeIcon,
  InfoIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "../../icons";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../../lib/i18n";
import { plainText } from "../../../../shared/plain-text.mts";
import {
  botsLabel,
  botsUsing,
  exceptionNote,
  matchesServer,
  mcpStatus,
  mcpShown,
  mcpSummary,
  type McpTarget,
} from "../../lib/kinbot/connectors";
import {
  asInput,
  botsOnMachine,
  gatewaySignIn,
  mcpApi,
  type McpList,
  type McpServer,
  type McpSignInNotice,
} from "../../lib/mcp";
import { useKinbotSignIns } from "./useSignInNeeds";
import { toast, useApp } from "../../store";
import {
  CopyFromMachine,
  GatewaySignInDialog,
  MachineSwitcher,
  ServerEditor,
  McpSignInDialog,
  Unsupported,
  useMcpList,
  useMcpMachines,
  useSignInNotices,
} from "../McpServers";
import { Pill, Switch } from "../ui";
import { compatNote, connectorBotsApi, applyBots, choiceOf, hasOwnServer } from "../../lib/kinbot/connectorsAdd";
import { AddMcpDialog, type AddTab } from "./AddMcpDialog";
import { ChooseBotsDialog } from "./BotChoice";
import { McpFirstTime } from "./ConnectorsFirstTime";
import { BotsOn, GroupHead, Tile } from "./ConnectorParts";
import { BoneRow, Loading, useRemembered } from "./finish";
import type { NeedItem } from "./ConnectorsNeeds";
import { SettingBlock } from "./SettingRows";

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** The glyph's tile: files, a database, search, a web address or a command. */
function glyphOf(name: string, server: McpServer): ReactNode {
  if (/file|folder|fs\b/i.test(name)) return <FolderIcon size={18} />;
  if (/sql|postgres|mongo|redis|database|\bdb\b/i.test(name)) return <DatabaseIcon size={18} />;
  if (/search|brave|exa|fetch/i.test(name)) return <SearchIcon size={18} />;
  return server.command !== undefined ? <TerminalIcon size={18} /> : <GlobeIcon size={18} />;
}

/** Where a tool runs, in a few words: on this computer, or at a web address (its host only; the whole address is behind the row). */
function whereLine(server: McpServer): string {
  if (server.command !== undefined) return t("connectors.tool.onComputer");
  try {
    return t("connectors.tool.atAddress", { host: new URL(server.url ?? "").host });
  } catch {
    return t("connectors.tool.atAddressPlain");
  }
}

/** The part that changes with a server: its status, from the list and the sign-ins the app already holds. */
function statusOf(
  name: string,
  server: McpServer,
  list: McpList,
  targets: McpTarget[],
  needsSignIn: boolean,
  byKinbot = false,
) {
  const { on } = botsUsing(name, server, list, targets);
  // (#72) a server Kinbot signed in over remote access is signed in, whatever T3's own gateway (which never saw that sign-in) says.
  return mcpStatus(server, {
    gateway: byKinbot ? "signed-in" : gatewaySignIn(list, name),
    needsSignIn: needsSignIn && !byKinbot,
    usedBy: on.length,
  });
}

/** A server's faces and words as one button that opens the choice of bots. */
function ChooseBotsButton({
  name,
  on,
  label,
  onChoose,
}: {
  name: string;
  on: Parameters<typeof BotsOn>[0]["bots"];
  label: string;
  onChoose: (name: string) => void;
}) {
  return (
    <button
      type="button"
      data-choose-bots={name}
      aria-label={t("connectors.tool.chooseBots", { name, label })}
      onClick={() => onChoose(name)}
      className="kin-cx-faces"
    >
      <BotsOn bots={on} label={label} />
    </button>
  );
}

/** The MCP command or address. A credential inside it is masked until the person asks to see it. */
function CommandLine({ server }: { server: McpServer }) {
  const [revealed, setRevealed] = useState(false);
  const whole = plainText(mcpSummary(server));
  const masked = mcpShown(server);
  return (
    <div>
      <div className="kin-cx-label">
        {server.command !== undefined ? t("connectors.tool.commandLabel") : t("connectors.tool.addressLabel")}
        {masked !== whole && (
          <button
            type="button"
            data-reveal
            aria-pressed={revealed}
            onClick={() => setRevealed(!revealed)}
            className="kin-cx-link"
          >
            {revealed ? t("connectors.tool.hideSecrets") : t("connectors.tool.showSecrets")}
          </button>
        )}
      </div>
      <code data-mcp-command className="kin-cx-command">
        {revealed ? whole : masked}
      </code>
    </div>
  );
}

/** The choice of bots for one tool. A bot with a definition of its own isn't in the list: the choice doesn't reach it. */
function ChooseBots({
  name,
  list,
  targets: all,
  environmentId,
  reload,
  onClose,
}: {
  name: string;
  list: McpList;
  targets: McpTarget[];
  environmentId?: string;
  reload: () => Promise<void>;
  onClose: () => void;
}) {
  const targets = all.filter(({ projectId }) => !hasOwnServer(list.projects[projectId]?.[name]));
  const server = list.servers[name]!;
  const on = botsUsing(name, server, list, targets).on.map((bot) => bot.slug);
  const initial = choiceOf(server.enabled, on, targets);
  return (
    <ChooseBotsDialog
      title={t("connectors.tool.chooseTitle", { name: plainText(name) })}
      targets={targets}
      initial={initial}
      // On for everyone with some bots off: a bot made later gets it until a change here is saved.
      note={server.enabled && initial.mode === "some" ? t("connectors.choice.newToo") : undefined}
      onSave={async (choice) => {
        await applyBots(name, choice, targets, environmentId);
        await reload();
      }}
      onClose={onClose}
    />
  );
}

/**
 * `addAsk` counts the phone's "Add a connector" asking for the new-server editor: each new number opens it. `onNeeds`
 * tells the page which tools wait for the person, for the box at its top.
 */
export function ConnectorsMcp({
  addAsk = 0,
  onNeeds,
  onKnown,
}: {
  addAsk?: number;
  onNeeds?: (items: NeedItem[]) => void;
  /** Called once the page knows which tools there are, or that it can't. */
  onKnown?: () => void;
} = {}) {
  const bots = useApp((state) => state.bots);
  const machines = useMcpMachines();
  const [picked, setPicked] = useState<string | null>(null);
  // A picked machine that went offline or was unpaired falls back to this one.
  const remote = machines.find((machine) => !machine.local && machine.environmentId === picked);
  const environmentId = remote?.environmentId;
  const { list, error, reload } = useMcpList(environmentId);
  const { notices: ownNotices } = useSignInNotices(Object.values(bots).map((bot) => bot.mainThreadId));
  const kinbotSignIns = useKinbotSignIns(); // (#72) Servers Kinbot signed in over remote access
  const kinbotSignedIn = new Set(remote ? [] : kinbotSignIns.map((entry) => entry.server));
  // A notice from before Kinbot signed that app in is answered.
  const notices = remote
    ? []
    : ownNotices.filter(
        (notice) => !kinbotSignIns.some((entry) => entry.server === notice.server && notice.at <= entry.at),
      );
  const [editing, setEditing] = useState<{ name: string | null; copy?: { name: string; server: McpServer } } | null>(
    null,
  );
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [answering, setAnswering] = useState<McpSignInNotice | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [query, setQuery] = useState("");
  const [openName, setOpenName] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const localId = machines.find((machine) => machine.local)?.environmentId;
  const targets = useMemo<McpTarget[]>(
    // Only the bots that run on the machine shown have a project there, and so a switch of their own.
    () => botsOnMachine(Object.values(bots), environmentId, localId),
    [bots, environmentId, localId],
  );
  const names = list?.supported ? Object.keys(list.servers).toSorted() : [];
  const settled = !!list || !!error;
  useEffect(() => {
    if (settled) onKnown?.();
  }, [settled, onKnown]);
  const toolCount = useRemembered("connectors.tools", list?.supported ? names.length : undefined, 3);
  const directPeers = machines.filter((machine) => !machine.local);
  const [adding, setAdding] = useState<AddTab | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [unresolved, setUnresolved] = useState<{ name: string; command: string }[]>([]);
  // The commands Codex bots can't start on this computer (the one real exception worth a note on a row).
  const loadCompat = useCallback(
    (signal?: AbortSignal) => {
      if (remote) return;
      connectorBotsApi.get(signal).then(
        (value) => setUnresolved(value.codex.unresolved),
        () => {},
      );
    },
    [remote],
  );
  useEffect(() => {
    const request = new AbortController();
    loadCompat(request.signal);
    return () => request.abort();
  }, [loadCompat]);
  // What was open belongs to the computer it was opened for: another one starts closed.
  const [shownFor, setShownFor] = useState(environmentId);
  if (shownFor !== environmentId) {
    setShownFor(environmentId);
    setOpenName(null);
    setRemoving(null);
    setEditing(null);
    setSigningIn(null);
    setAdding(null);
    setChoosing(null);
    setUnresolved([]);
  }
  /** Opens a row, or closes it; a question left open on one ("Remove?") doesn't wait for it to open again. */
  const toggleRow = (name: string) => {
    setRemoving(null);
    setOpenName(openName === name ? null : name);
  };
  const panelId = useId();
  const onAdd = () => setAdding("import");
  const [asked, setAsked] = useState(addAsk);
  if (addAsk !== asked) {
    setAsked(addAsk);
    if (addAsk > 0) setAdding("import");
  }

  // What the old pane did on each row: the switch, and Sign out of the MCP Gateway.
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (name: string, on: boolean) => {
    if (!list) return;
    setBusy(name);
    try {
      await mcpApi.save(name, asInput(list.servers[name], on), environmentId);
      await reload();
    } catch (failure) {
      toast(errorText(failure, t("connectors.tool.changeFailed")));
    } finally {
      setBusy(null);
    }
  };
  const signOut = async (name: string) => {
    setBusy(name);
    try {
      await mcpApi.gatewaySignOut(name, environmentId);
      toast(t("connectors.tool.signedOut", { name }));
      await reload();
    } catch (failure) {
      toast(errorText(failure, t("connectors.tool.signOutFailed")));
    } finally {
      setBusy(null);
    }
  };
  const remove = async (name: string) => {
    setBusy(name);
    try {
      await mcpApi.remove(name, environmentId);
      setRemoving(null);
      setOpenName(null);
      toast(t("connectors.tool.removed", { name }));
      await reload();
      loadCompat();
    } catch (failure) {
      toast(errorText(failure, t("connectors.tool.removeFailed")));
    } finally {
      setBusy(null);
    }
  };

  const syncFleet = async () => {
    setSyncing(true);
    try {
      const { results } = await mcpApi.sync();
      const ok = results.filter((result) => !result.error);
      const missing = ok.flatMap((result) =>
        result.needsSecrets.map((secret) => t("connectors.sync.secretOn", { secret, label: result.label })),
      );
      toast(
        missing.length
          ? t("connectors.sync.doneWithSecrets", { count: ok.length, missing: missing.join(", ") })
          : t("connectors.sync.done", { count: ok.length }),
      );
    } catch (failure) {
      toast(errorText(failure, t("connectors.sync.failed")));
    } finally {
      setSyncing(false);
    }
  };

  // What each tool says, once: its status, the bots on it, and so what waits for the person.
  const rows = list?.supported
    ? names.map((name) => {
        const server = list.servers[name]!;
        const notice = notices.find((candidate) => candidate.server === name) ?? null;
        const status = statusOf(name, server, list, targets, notice !== null, kinbotSignedIn.has(name));
        return { name, server, notice, status, using: botsUsing(name, server, list, targets) };
      })
    : [];
  // An agent asked for a sign-in to a tool that isn't in the list (it was removed since): the person still sees it.
  const strays = [...new Map(notices.map((notice) => [notice.server, notice])).values()].filter(
    (notice) => !names.includes(notice.server),
  );
  // Everything a need shows or does, so a new notice (a later sign-in request) or another computer makes a new list.
  const needsKey = [
    environmentId ?? "",
    ...rows
      .filter((row) => row.status.action)
      .map(
        (row) =>
          `${row.name}:${row.status.action}:${row.status.reason ?? ""}:${row.notice?.threadId}:${row.notice?.at}`,
      ),
    ...strays.map((notice) => `${notice.server}:stray:${notice.threadId}:${notice.at}`),
  ].join("|");
  const latest = useRef({ rows, strays });
  useEffect(() => {
    latest.current = { rows, strays };
  });
  useEffect(() => {
    // `needsKey` says what is waiting; the rows themselves (and their closures) are read from `latest`.
    if (needsKey === "") return onNeeds?.([]);
    const { rows: now, strays: lost } = latest.current;
    const needs: NeedItem[] = now
      .filter((row) => row.status.action)
      .map((row) => ({
        id: `mcp:${row.name}`,
        name: plainText(row.name),
        line: row.status.reason ?? row.status.label,
        icon: glyphOf(row.name, row.server),
        action: row.status.action === "sign-in" ? t("connectors.signIn") : t("connectors.tool.addKey"),
        main: row.status.action === "sign-in",
        run: () =>
          row.status.action === "sign-in"
            ? row.notice
              ? setAnswering(row.notice)
              : setSigningIn(row.name)
            : setEditing({ name: row.name }),
      }));
    for (const notice of lost)
      needs.push({
        id: `mcp:${notice.server}`,
        name: plainText(notice.server),
        line: t("connectors.status.needsSignIn"),
        icon: <TerminalIcon size={18} />,
        action: t("connectors.signIn"),
        main: true,
        run: () => setAnswering(notice),
      });
    onNeeds?.(needs);
  }, [needsKey, onNeeds, latest]);
  useEffect(() => () => onNeeds?.([]), [onNeeds]);

  const text = query.trim();
  // A tool that needs the person is in the box above and here too: its row is where it is changed or removed.
  const shown = rows.filter((row) => matchesServer(row.name, row.server, query));

  const switcher = machines.length > 1 && (
    <MachineSwitcher machines={machines} selected={environmentId} onSelect={setPicked} />
  );
  let body: ReactNode;
  if (!list) {
    body = error ? (
      <p role="alert" className="px-4 py-4 text-[13px] text-danger-text">
        {error}
      </p>
    ) : null;
  } else if (!list.supported) {
    body = (
      <div className="px-4 py-4">
        <Unsupported machine={remote?.label} />
      </div>
    );
  } else if (names.length === 0) {
    body = (
      <McpFirstTime
        remote={remote?.label}
        onOpen={(tab) => (tab === "hand" ? setEditing({ name: null }) : setAdding(tab))}
      />
    );
  } else if (shown.length === 0) {
    body = (
      <p role="status" className="px-4 py-4 text-[13px] text-text-subtle">
        {t("connectors.tools.noMatch", { query: text })}
      </p>
    );
  } else {
    body = (
      <ul className="kin-cx-tools">
        {shown.map(({ name, server, notice, status, using }) => {
          const label = botsLabel(using.on, using.total);
          const open = openName === name;
          const panel = `${panelId}-${names.indexOf(name)}`;
          const title = plainText(name);
          const exception = exceptionNote(list, name, targets);
          const compat = compatNote(name, unresolved);
          return (
            <li
              key={name}
              data-mcp={name}
              data-status={status.kind}
              data-open={open ? "" : undefined}
              className="kin-cx-tool"
            >
              <div
                className="kin-cx-tool-row"
                onClick={(event) => {
                  // The row is one big target for a pointer; the name's button is what the keyboard and a screen reader use.
                  if (!(event.target as HTMLElement).closest("button, a, input")) toggleRow(name);
                }}
              >
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? panel : undefined}
                  aria-label={t("connectors.tool.open", { name: title, state: status.reason ?? status.label })}
                  onClick={() => toggleRow(name)}
                  className="kin-cx-tool-main"
                >
                  <Tile>{glyphOf(name, server)}</Tile>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-semibold">{title}</span>
                    <span
                      className={clsx(
                        "block truncate text-[12.5px]",
                        status.reason ? "text-danger-text" : "text-text-subtle",
                      )}
                    >
                      {status.reason ?? (
                        <>
                          <span className="kin-cx-wide">{whereLine(server)}</span>
                          <span className="kin-cx-narrow">{status.label}</span>
                        </>
                      )}
                    </span>
                    {(compat || exception) && (
                      <span className="kin-cx-aside" data-tone={compat ? "warn" : undefined}>
                        {compat ? (
                          <TriangleAlertIcon size={12} aria-hidden="true" />
                        ) : (
                          <InfoIcon size={12} aria-hidden="true" />
                        )}
                        {compat ? (
                          <span data-compat title={t("connectors.tool.compatTitle")} className="truncate">
                            {compat}
                          </span>
                        ) : (
                          <span data-exception className="truncate">
                            {exception}
                          </span>
                        )}
                      </span>
                    )}
                  </span>
                </button>
                {label ? (
                  <ChooseBotsButton name={name} on={using.on} label={label} onChoose={setChoosing} />
                ) : (
                  <span className="kin-cx-faces" aria-hidden="true" />
                )}
                <span key={status.label} className="kin-cx-status kin-swap" data-tone={status.tone}>
                  {status.label}
                </span>
                <ChevronRightIcon
                  size={17}
                  aria-hidden="true"
                  className="kin-cx-chevron"
                  data-open={open ? "" : undefined}
                />
              </div>
              {open && (
                <div id={panel} className="kin-cx-tool-panel kin-swap">
                  {compat && (
                    <p className="kin-cx-aside-full" data-tone="warn">
                      <TriangleAlertIcon size={14} aria-hidden="true" />
                      <span>{t("connectors.tool.compatTitle")}</span>
                    </p>
                  )}
                  {exception && (
                    <p className="kin-cx-aside-full">
                      <InfoIcon size={14} aria-hidden="true" />
                      <span>{exception}</span>
                    </p>
                  )}
                  {notice && (
                    <p data-signin-asked className="text-[12.5px] text-warn-text">
                      {t("connectors.tool.signInAsked")}
                    </p>
                  )}
                  <div className="kin-cx-tool-state">
                    <label className="kin-cx-onoff">
                      <Switch
                        checked={server.enabled}
                        onChange={(on) => void toggle(name, on)}
                        label={t("connectors.tool.onOff", { name: title })}
                        busy={busy === name}
                        disabled={busy === name}
                      />
                      <span>{server.enabled ? t("connectors.tool.on") : t("connectors.tool.off")}</span>
                    </label>
                    {gatewaySignIn(list, name) === "signed-in" && (
                      <button
                        type="button"
                        disabled={busy === name}
                        onClick={() => void signOut(name)}
                        aria-label={t("connectors.tool.signOutOf", { name: title })}
                        className="kin-cx-link"
                      >
                        {t("connectors.tool.signOut")}
                      </button>
                    )}
                  </div>
                  <CommandLine key={mcpSummary(server)} server={server} />
                  <div className="kin-cx-tool-actions">
                    {removing === name ? (
                      <span
                        role="group"
                        aria-label={t("connectors.tool.removeGroup", { name: title })}
                        className="kin-cx-confirm"
                      >
                        <span className="kin-cx-confirm-text">{t("connectors.tool.removeAsk", { name: title })}</span>
                        <Pill
                          variant="danger"
                          loading={busy === name}
                          onClick={() => void remove(name)}
                          className="max-md:h-11"
                        >
                          {t("connectors.tool.remove")}
                        </Pill>
                        <Pill
                          variant="soft"
                          onClick={() => setRemoving(null)}
                          disabled={busy === name}
                          className="max-md:h-11"
                        >
                          {t("connectors.tool.keep")}
                        </Pill>
                      </span>
                    ) : (
                      <>
                        <Pill
                          variant="soft"
                          onClick={() => setRemoving(name)}
                          aria-label={t("connectors.tool.removeNamed", { name: title })}
                          className="max-md:h-11"
                        >
                          {t("connectors.tool.remove")}
                        </Pill>
                        <span className="kin-cx-grow" />
                        <Pill
                          variant="soft"
                          onClick={() => setEditing({ name })}
                          aria-label={t("connectors.tool.editNamed", { name: title })}
                          className="kin-cx-edit max-md:h-11"
                        >
                          {t("connectors.tool.edit")}
                        </Pill>
                      </>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  const wide = list?.supported && names.length > 0;
  return (
    <SettingBlock id="connectors.mcp" bare>
      <GroupHead
        title={t("connectors.tools.title")}
        aside={
          (wide || (!settled && toolCount > 0)) && (
            <div className={clsx("flex items-center gap-2.5", wide ? "kin-swap" : "invisible")}>
              <label className="kf-search w-52 max-md:hidden">
                <SearchIcon size={15} aria-hidden="true" />
                <input
                  type="search"
                  aria-label={t("connectors.tools.search")}
                  placeholder={t("connectors.tools.searchIn", { count: names.length })}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="text-[13px]"
                />
              </label>
              <Pill variant="tonal" onClick={onAdd} className="max-md:hidden">
                <PlusIcon size={14} aria-hidden="true" /> {t("connectors.tools.add")}
              </Pill>
            </div>
          )
        }
      >
        {remote ? t("connectors.tools.subtitleRemote", { machine: remote.label }) : t("connectors.tools.subtitle")}
      </GroupHead>
      {switcher}
      <div className="kin-cx-card settings-card">
        <Loading
          loading={!settled}
          label={t("connectors.tools.loading")}
          skeleton={<ToolsShape rows={Math.max(1, toolCount)} />}
        >
          {body}
        </Loading>
      </div>
      {list?.supported && !remote && directPeers.length > 0 && names.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Pill variant="soft" disabled={syncing} onClick={() => void syncFleet()} title={t("connectors.sync.title")}>
            <RefreshCwIcon size={13} aria-hidden="true" />{" "}
            {syncing ? t("connectors.sync.syncing") : t("connectors.sync.button", { count: directPeers.length })}
          </Pill>
        </div>
      )}
      {list?.supported && names.length > 0 && (
        <p className="mt-3 text-pretty text-[12.5px] leading-5 text-text-subtle">
          {remote ? t("connectors.tools.noteRemote", { machine: remote.label }) : t("connectors.tools.note")}
        </p>
      )}
      {list?.supported && !remote && (
        <CopyFromMachine taken={names} onCopy={(copy) => setEditing({ name: null, copy })} />
      )}
      {adding && list?.supported && (
        <AddMcpDialog
          names={names}
          targets={targets}
          environmentId={environmentId}
          initial={adding}
          onClose={() => setAdding(null)}
          onAdded={() => {
            void reload();
            loadCompat();
          }}
          onByHand={() => {
            setAdding(null);
            setEditing({ name: null });
          }}
        />
      )}
      {choosing && list?.servers[choosing] && (
        <ChooseBots
          key={choosing}
          name={choosing}
          list={list}
          targets={targets}
          environmentId={environmentId}
          reload={reload}
          onClose={() => setChoosing(null)}
        />
      )}
      {editing && list && (
        <ServerEditor
          name={editing.name}
          initialName={editing.copy?.name}
          server={editing.name ? list.servers[editing.name] : editing.copy?.server}
          taken={names}
          environmentId={environmentId}
          machine={remote?.label}
          targets={targets}
          list={editing.name ? list : undefined}
          reload={reload}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
      {signingIn && (
        <GatewaySignInDialog
          key={`${environmentId ?? ""}:${signingIn}`}
          server={signingIn}
          environmentId={environmentId}
          onClose={() => setSigningIn(null)}
        />
      )}
      {answering && <McpSignInDialog notice={answering} onClose={() => setAnswering(null)} />}
    </SettingBlock>
  );
}

/** The tools' rows while the list loads: as many as last time. */
function ToolsShape({ rows }: { rows: number }) {
  return Array.from({ length: rows }, (_, index) => <BoneRow key={index} index={index} end={64} />);
}
