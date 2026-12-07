// fork: Settings › Connectors › MCP servers (issue #82, part 1; "11 · Connectors"). The list that used to sit under
// Settings › Computer, drawn as the board shows it: each server with its command or address, whether it is ready or why
// it isn't, and which bots use it. Opening a row, adding a server, signing in, copying one from another machine and
// syncing are the same flows as before (`McpServers.tsx`); this file draws the rows.
//
// Seams for part 2: `onAdd` is the one place a server is added from (it opens the by-hand editor today; the import,
// popular and pasted-JSON chooser replaces it), and `statusOf` is the one place a row's status is worked out (the
// per-bot choice and a verify-before-save result join it).
import { clsx } from "clsx";
import { ChevronRight, Database, Folder, Globe, Plus, RefreshCw, Search, Terminal } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { botsLabel, botsUsing, matchesServer, mcpStatus, mcpSummary, type McpTarget } from "../../lib/fork/connectors";
import { asInput, botsOnMachine, gatewaySignIn, mcpApi, type McpList, type McpServer } from "../../lib/mcp";
import { toast, useApp } from "../../store";
import {
  CopyFromMachine,
  exceptions,
  GatewaySignInDialog,
  MachineSwitcher,
  ServerEditor,
  SignInBanners,
  Unsupported,
  useMcpList,
  useMcpMachines,
  useSignInNotices,
} from "../McpServers";
import { Pill, Switch } from "../ui";
import { BotsOn, GroupHead, RowSkeletons, StatusPill, Tile } from "./ConnectorParts";
import { SettingBlock } from "./SettingRows";

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** A glyph that hints at what the server is: files, a database, search, a web address or a command. */
function glyphOf(name: string, server: McpServer): ReactNode {
  if (/file|folder|fs\b/i.test(name)) return <Folder size={17} />;
  if (/sql|postgres|mongo|redis|database|\bdb\b/i.test(name)) return <Database size={17} />;
  if (/search|brave|exa|fetch/i.test(name)) return <Search size={17} />;
  return server.command !== undefined ? <Terminal size={17} /> : <Globe size={17} />;
}

/** The part that changes with a server: its status, from the list and the sign-ins the app already holds. */
function statusOf(name: string, server: McpServer, list: McpList, targets: McpTarget[], needsSignIn: boolean) {
  const { on } = botsUsing(name, server, list, targets);
  return mcpStatus(server, { gateway: gatewaySignIn(list, name), needsSignIn, usedBy: on.length });
}

/** `addAsk` counts the phone's "Add a connector" asking for the new-server editor: each new number opens it. */
export function ConnectorsMcp({ addAsk = 0 }: { addAsk?: number } = {}) {
  const bots = useApp((state) => state.bots);
  const machines = useMcpMachines();
  const [picked, setPicked] = useState<string | null>(null);
  // A picked machine that went offline or was unpaired falls back to this one.
  const remote = machines.find((machine) => !machine.local && machine.environmentId === picked);
  const environmentId = remote?.environmentId;
  const { list, error, reload } = useMcpList(environmentId);
  const { notices: ownNotices } = useSignInNotices(Object.values(bots).map((bot) => bot.mainThreadId));
  const notices = remote ? [] : ownNotices;
  const [editing, setEditing] = useState<{ name: string | null; copy?: { name: string; server: McpServer } } | null>(
    null,
  );
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [query, setQuery] = useState("");
  const localId = machines.find((machine) => machine.local)?.environmentId;
  const targets = useMemo<McpTarget[]>(
    // Only the bots that run on the machine shown have a project there, and so a switch of their own.
    () => botsOnMachine(Object.values(bots), environmentId, localId),
    [bots, environmentId, localId],
  );
  const names = list?.supported ? Object.keys(list.servers).toSorted() : [];
  const shown = list ? names.filter((name) => matchesServer(name, list.servers[name], query)) : [];
  const directPeers = machines.filter((machine) => !machine.local);
  // Part 2 replaces this with the chooser (import, popular, paste JSON, by hand).
  const onAdd = () => setEditing({ name: null });
  const [asked, setAsked] = useState(addAsk);
  if (addAsk !== asked) {
    setAsked(addAsk);
    if (addAsk > 0) setEditing({ name: null });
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
      toast(errorText(failure, "Couldn't change the server"));
    } finally {
      setBusy(null);
    }
  };
  const signOut = async (name: string) => {
    setBusy(name);
    try {
      await mcpApi.gatewaySignOut(name, environmentId);
      toast(`Signed out of ${name}`);
      await reload();
    } catch (failure) {
      toast(errorText(failure, "Couldn't sign out"));
    } finally {
      setBusy(null);
    }
  };

  const syncFleet = async () => {
    setSyncing(true);
    try {
      const { results } = await mcpApi.sync();
      const ok = results.filter((result) => !result.error);
      const missing = ok.flatMap((result) => result.needsSecrets.map((secret) => `${secret} on ${result.label}`));
      const where = `${ok.length} machine${ok.length === 1 ? "" : "s"}`;
      toast(
        missing.length
          ? `Synced MCP servers to ${where}. Enter secrets for: ${missing.join(", ")}.`
          : `Synced MCP servers to ${where}.`,
      );
    } catch (failure) {
      toast(errorText(failure, "Couldn't sync MCP servers"));
    } finally {
      setSyncing(false);
    }
  };

  const switcher = machines.length > 1 && (
    <MachineSwitcher machines={machines} selected={environmentId} onSelect={setPicked} />
  );
  let body: ReactNode;
  if (!list) {
    body = error ? (
      <p role="alert" className="px-4 py-4 text-[13px] text-danger-text">
        {error}
      </p>
    ) : (
      <RowSkeletons rows={3} label="Loading MCP servers" />
    );
  } else if (!list.supported) {
    body = (
      <div className="px-4 py-4">
        <Unsupported machine={remote?.label} />
      </div>
    );
  } else if (names.length === 0) {
    body = (
      <div data-mcp-empty className="flex flex-col items-start gap-3 px-4 py-5">
        <div>
          <div className="text-[14px] font-semibold">
            {remote ? `No MCP servers on ${remote.label} yet` : "No MCP servers yet"}
          </div>
          <div className="mt-0.5 text-[12.5px] text-text-subtle">
            Add one to give your bots its tools: a command that runs here, or a web address.
          </div>
        </div>
        <Pill onClick={onAdd} className="max-md:h-11">
          <Plus size={14} aria-hidden="true" /> Add MCP server
        </Pill>
      </div>
    );
  } else if (shown.length === 0) {
    body = (
      <p role="status" className="px-4 py-4 text-[13px] text-text-subtle">
        No server matches “{query.trim()}”.
      </p>
    );
  } else {
    body = shown.map((name) => {
      const server = list.servers[name];
      const needsSignIn = notices.some((notice) => notice.server === name);
      const status = statusOf(name, server, list, targets, needsSignIn);
      const using = botsUsing(name, server, list, targets);
      const label = botsLabel(using.on, using.total);
      const open = () => setEditing({ name });
      const exception = exceptions(list, name, targets);
      return (
        <div
          key={name}
          data-mcp={name}
          data-status={status.label}
          className="kin-conn-row flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 hover:bg-hover active:bg-active"
        >
          <button
            type="button"
            onClick={open}
            aria-label={`${name}: ${status.reason ?? status.label}`}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            <Tile>{glyphOf(name, server)}</Tile>
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-2 text-[14px] font-semibold">
                <span className="truncate">{name}</span>
                {exception && (
                  <span
                    data-exception
                    className="shrink-0 rounded-full bg-fill-2 px-2 py-px text-[11px] font-medium text-text-subtle"
                  >
                    {exception}
                  </span>
                )}
              </span>
              <span
                className={clsx(
                  "block truncate text-[12.5px]",
                  status.reason ? "text-danger-text" : "font-mono text-[12px] text-text-subtle",
                )}
              >
                {status.reason ?? mcpSummary(server)}
              </span>
              <BotsOn bots={using.on} label={label} className="mt-0.5 md:hidden" />
            </span>
          </button>
          <BotsOn bots={using.on} label={label} className="max-md:hidden" />
          <StatusPill tone={status.tone}>{status.label}</StatusPill>
          {status.action && (
            <Pill
              onClick={status.action === "Sign in" ? () => setSigningIn(name) : open}
              aria-label={`${status.action} ${name}`}
              className="max-md:hidden"
            >
              {status.action}
            </Pill>
          )}
          {gatewaySignIn(list, name) === "signed-in" && (
            <button
              type="button"
              disabled={busy === name}
              onClick={() => void signOut(name)}
              aria-label={`Sign out of ${name}`}
              className="flex min-h-9 shrink-0 items-center px-1 text-[12.5px] text-text-subtle underline-offset-2 hover:text-fg hover:underline disabled:opacity-40"
            >
              Sign out
            </button>
          )}
          <Switch
            checked={server.enabled}
            onChange={(on) => void toggle(name, on)}
            label={`${name} on or off`}
            busy={busy === name}
            disabled={busy === name}
          />
          <ChevronRight size={17} aria-hidden="true" className="shrink-0 text-text-subtle md:hidden" />
        </div>
      );
    });
  }

  return (
    <SettingBlock id="connectors.mcp" bare>
      <GroupHead
        title="MCP servers"
        aside={
          list?.supported &&
          names.length > 0 && (
            <>
              <label className="flex h-9 w-56 items-center gap-2 rounded-lg border border-line bg-fill-1 px-2.5 max-md:hidden">
                <Search size={14} aria-hidden="true" className="shrink-0 text-text-placeholder" />
                <input
                  type="search"
                  aria-label="Search MCP servers"
                  placeholder={`Search ${names.length} server${names.length === 1 ? "" : "s"}`}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-text-placeholder [&::-webkit-search-cancel-button]:hidden"
                />
              </label>
              <Pill onClick={onAdd} className="max-md:hidden">
                <Plus size={14} aria-hidden="true" /> Add MCP server
              </Pill>
            </>
          )
        }
      >
        {remote
          ? `On every bot on ${remote.label}.`
          : "Tools that run on this computer or at a web address. Each one says which bots get it."}
      </GroupHead>
      {switcher}
      <SignInBanners notices={notices} />
      <div className="settings-card overflow-hidden rounded-[16px]">{body}</div>
      {list?.supported && !remote && directPeers.length > 0 && names.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Pill
            variant="soft"
            disabled={syncing}
            onClick={() => void syncFleet()}
            title="Push these MCP server definitions to all online paired machines via T3 settings"
          >
            <RefreshCw size={13} aria-hidden="true" />{" "}
            {syncing ? "Syncing…" : `Sync to ${directPeers.length} machine${directPeers.length === 1 ? "" : "s"}`}
          </Pill>
        </div>
      )}
      {list?.supported && names.length > 0 && (
        <p className="mt-3 px-1 text-[12.5px] leading-5 text-text-subtle">
          {remote
            ? `Bots on ${remote.label} get changes when their next session starts.`
            : "Bots get changes when their next session starts. Open a server to choose which bots get it."}
        </p>
      )}
      {list?.supported && !remote && (
        <CopyFromMachine taken={names} onCopy={(copy) => setEditing({ name: null, copy })} />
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
    </SettingBlock>
  );
}
