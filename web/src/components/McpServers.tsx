// The hooks and pieces Settings › Connectors (kinbot/ConnectorsMcp.tsx) draws its own rows from are exported below.
// MCP servers: Settings → MCP servers (every Bot, on this machine or any paired one), a Bot's own list in
// Details, the add/edit sheet and T3's sign-ins. Secrets are write-only: a stored one shows as "Stored"
// with Replace, never its value.
import { ScrollStrip } from "./kinbot/ScrollStrip";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CopyIcon, ExternalLinkIcon, KeyRoundIcon, LockIcon, PlusIcon, RefreshCwIcon, TrashIcon } from "../icons";
import { Group } from "./SettingsParts";
import { t } from "../lib/i18n";
import { SaidValue } from "./kinbot/HelperAsk";
import { RequestSeal } from "./kinbot/RequestSeal";
import { RowCard } from "./kinbot/Receipt";
import { IconTile } from "./kinbot/RichCard";
import { Modal, Pill, Spinner, Switch } from "./ui";
import { loadMachines, toast, useApp } from "../store";
import type { Bot, Machine } from "../lib/types";
import { perThread, useEveryThread } from "../lib/kinbot/threadParts";
import {
  asInput,
  botsOnMachine,
  gatewaySignIn,
  markSignedIn,
  mcpApi,
  notifyMcpChange,
  onMcpChange,
  serverSummary,
  signedInSince,
  signInNotices,
  withoutSecrets,
  type McpEffective,
  type McpList,
  type McpServer,
  type McpServerInput,
  type McpSignInNotice,
  type McpValueInput,
} from "../lib/mcp";
import { Checkbox } from "./kinbot/Checkbox"; // The app's checkbox, not the browser's
import { OAuthConnect } from "./kinbot/OAuthConnect"; // Connect, for a server that asks for a sign-in (#82)
import { SignInSheet } from "./kinbot/SignInSheet"; // (#72) Signing in from the phone, over remote access
import { exceptionNote, mcpShown } from "../lib/kinbot/connectors";
import { BoneRow, Chip, Row, Rows, Tile } from "./kinbot/finish";
import { toolGlyph } from "./kinbot/ConnectorParts";
import { botsWaitingOn, markServerSignedIn } from "../lib/kinbot/signInNeedsStore";
import { useKinbotSignIns } from "./kinbot/useSignInNeeds";

const errorText = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** One machine's servers: this machine's, or a paired machine's by `environmentId`. */
export function useMcpList(environmentId?: string) {
  const [state, setState] = useState<{ environmentId?: string; list: McpList | null; error: string }>({
    list: null,
    error: "",
  });
  const latest = useRef(0);
  // Only the newest answer counts: reloads can overlap and finish out of order.
  const reload = useCallback(() => {
    const request = ++latest.current;
    return mcpApi.list(environmentId).then(
      (value) => {
        if (request === latest.current) setState({ environmentId, list: value, error: "" });
      },
      (e: unknown) => {
        if (request === latest.current)
          setState((s) => ({
            environmentId,
            list: s.environmentId === environmentId ? s.list : null,
            error: errorText(e, t("tools.edit.loadFailed")),
          }));
      },
    );
  }, [environmentId]);
  useEffect(() => {
    void reload();
    return onMcpChange(() => void reload());
  }, [reload]);
  // One machine's list never shows under another's name while the next one loads.
  const current = state.environmentId === environmentId ? state : null;
  return { list: current?.list ?? null, error: current?.error ?? "", reload };
}

/** The machines whose servers can be changed from here: this one, and every online machine paired directly. */
export function useMcpMachines(): Machine[] {
  const machines = useApp((s) => s.machines);
  useEffect(() => {
    if (!machines) void loadMachines();
  }, [machines]);
  return useMemo(
    () =>
      (machines ?? []).filter(
        (machine) => machine.local || (machine.route === "direct" && machine.status === "online"),
      ),
    [machines],
  );
}

const signInsOf = perThread((data) => Object.values(data.items).filter((item) => !!item.mcpSignIn));

/** Sign-in notices in the given threads' loaded items, newest per server, minus the ones signed in since. */
export function useSignInNotices(threadIds: (string | null)[]) {
  const asked = useEveryThread(signInsOf);
  const [signedIn, setSignedIn] = useState(0);
  useEffect(() => onMcpChange(() => setSignedIn((n) => n + 1)), []);
  const key = threadIds.join("\n");
  const notices = useMemo(
    () => threadIds.flatMap((id) => (id ? signInNotices(asked[id] ?? []) : [])),
    // `key` stands for the ids; `signedIn` re-reads after a sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asked, key, signedIn],
  );
  return { notices };
}

// ---------- Settings → MCP servers ----------
export function McpServersPane() {
  const bots = useApp((s) => s.bots);
  const machines = useMcpMachines();
  const [picked, setPicked] = useState<string | null>(null);
  // A picked machine that went offline or was unpaired falls back to this one.
  const remote = machines.find((machine) => !machine.local && machine.environmentId === picked);
  const environmentId = remote?.environmentId;
  const { list, error, reload } = useMcpList(environmentId);
  // Sign-in notices come from this machine's conversations.
  const { notices: ownNotices } = useSignInNotices(Object.values(bots).map((bot) => bot.mainThreadId));
  const notices = remote ? [] : ownNotices;
  // (#72) A server Kinbot signed in itself holds its token as a header: T3's gateway, which never saw that sign-in, still calls it signed out.
  const kinbotSignIns = useKinbotSignIns();
  const [editing, setEditing] = useState<{ name: string | null; copy?: { name: string; server: McpServer } } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const targets = useMemo(
    () => botsOnMachine(Object.values(bots), environmentId, machines.find((machine) => machine.local)?.environmentId),
    [bots, environmentId, machines],
  );
  // An open sheet belongs to the machine it was opened for, whether it was switched away from or went offline.
  useEffect(() => {
    setEditing(null);
    setSigningIn(null);
  }, [environmentId]);
  const switcher = machines.length > 1 && (
    <MachineSwitcher machines={machines} selected={environmentId} onSelect={setPicked} />
  );
  if (!list)
    return (
      <>
        {switcher}
        {error ? (
          <p role="alert" className="px-1 text-[13px] text-danger">
            {error}
          </p>
        ) : (
          <div role="status" className="grid h-32 place-items-center">
            <Spinner />
          </div>
        )}
      </>
    );
  if (!list.supported)
    return (
      <>
        {switcher}
        <Unsupported machine={remote?.label} />
      </>
    );
  const names = Object.keys(list.servers).sort();
  const directPeers = machines.filter((machine) => !machine.local);
  const toggle = async (name: string, on: boolean) => {
    setBusy(name);
    try {
      await mcpApi.save(name, asInput(list.servers[name], on), environmentId);
      await reload();
    } catch (e) {
      toast(errorText(e, t("mcp.changeFailed")));
    } finally {
      setBusy(null);
    }
  };
  const signOut = async (name: string) => {
    setBusy(name);
    try {
      await mcpApi.gatewaySignOut(name, environmentId);
      toast(t("mcp.signedOut", { name }));
      await reload();
    } catch (e) {
      toast(errorText(e, t("mcp.signOutFailed")));
    } finally {
      setBusy(null);
    }
  };
  const syncFleet = async () => {
    setSyncing(true);
    try {
      const { results } = await mcpApi.sync();
      const ok = results.filter((r) => !r.error);
      const missing = ok.flatMap((r) => r.needsSecrets.map((s) => t("mcp.secretOn", { secret: s, machine: r.label })));
      toast(
        missing.length
          ? t("mcp.syncedSecrets", { count: ok.length, list: missing.join(", ") })
          : t("mcp.synced", { count: ok.length }),
      );
    } catch (e) {
      toast(errorText(e, t("mcp.syncFailed")));
    } finally {
      setSyncing(false);
    }
  };
  return (
    <>
      {switcher}
      <SignInBanners notices={notices} />
      <Group title={remote ? t("mcp.groupRemote", { label: remote.label }) : t("mcp.group")}>
        {names.length === 0 && (
          <p className="px-4 py-3.5 text-[13px] text-muted">
            {remote ? t("mcp.noneRemote", { label: remote.label }) : t("mcp.none")}
          </p>
        )}
        {names.map((name) => {
          const byKinbot = !remote && kinbotSignIns.some((entry) => entry.server === name);
          const gateway = byKinbot ? "signed-in" : gatewaySignIn(list, name);
          return (
            <ServerRow
              key={name}
              name={name}
              summary={serverSummary(list.servers[name])}
              tag={
                [
                  exceptionNote(list, name, targets),
                  gateway ? (gateway === "signed-in" ? t("mcp.gatewayIn") : t("mcp.gateway")) : undefined,
                ]
                  .filter(Boolean)
                  .join(" · ") || undefined
              }
              enabled={list.servers[name].enabled}
              command={list.servers[name].command !== undefined}
              busy={busy === name}
              needsSignIn={!byKinbot && notices.some((notice) => notice.server === name)}
              onOpen={() => setEditing({ name })}
              onToggle={(on) => void toggle(name, on)}
            >
              {gateway === "signed-out" && (
                <Pill
                  variant="soft"
                  disabled={busy === name}
                  onClick={() => setSigningIn(name)}
                  aria-label={t("mcp.signInTo", { name })}
                >
                  {t("mcp.signIn")}
                </Pill>
              )}
              {gateway === "signed-in" && !byKinbot && (
                <button
                  type="button"
                  disabled={busy === name}
                  onClick={() => void signOut(name)}
                  aria-label={t("mcp.signOutOf", { name })}
                  className="flex min-h-9 shrink-0 items-center px-1 text-[12.5px] text-muted underline-offset-2 hover:text-fg hover:underline disabled:opacity-40"
                >
                  {t("mcp.signOut")}
                </button>
              )}
            </ServerRow>
          );
        })}
      </Group>
      <div className="flex flex-wrap items-center gap-2">
        <Pill onClick={() => setEditing({ name: null })}>
          <PlusIcon size={14} /> {t("mcp.add")}
        </Pill>
        {!remote && directPeers.length > 0 && names.length > 0 && (
          <Pill variant="soft" disabled={syncing} onClick={() => void syncFleet()} title={t("mcp.syncTitle")}>
            <RefreshCwIcon size={13} /> {syncing ? t("mcp.syncing") : t("mcp.syncTo", { count: directPeers.length })}
          </Pill>
        )}
      </div>
      <p className="mt-4 px-1 text-[12.5px] leading-5 text-muted">
        {remote ? t("mcp.nextSessionRemote", { label: remote.label }) : t("mcp.nextSession")}
      </p>
      {!remote && <CopyFromMachine taken={names} onCopy={(copy) => setEditing({ name: null, copy })} />}
      {editing && (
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
    </>
  );
}

/** Whose servers the pane shows. Only there once a second machine can be managed. */
export function MachineSwitcher({
  machines,
  selected,
  onSelect,
}: {
  machines: Machine[];
  selected: string | undefined;
  onSelect: (environmentId: string | null) => void;
}) {
  return (
    <ScrollStrip
      role="radiogroup"
      aria-label={t("tools.edit.machine")}
      outer="mb-4"
      className="gap-1 rounded-full bg-card p-1 text-[13px]"
    >
      {machines.map((machine) => {
        const on = machine.local ? !selected : machine.environmentId === selected;
        return (
          <button
            key={machine.environmentId}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onSelect(machine.local ? null : machine.environmentId)}
            className={`h-8 min-w-max flex-1 rounded-full px-3 ${on ? "bg-elevated shadow-sm" : "text-muted"}`}
          >
            {machine.label}
            {machine.local && <span className="text-muted"> · {t("tools.edit.thisMachine")}</span>}
          </button>
        );
      })}
    </ScrollStrip>
  );
}

export type BotTarget = { bot: Bot; projectId: string };

// ---------- Copy a server from a linked machine ----------
/** Another machine's servers through T3's link. Only the definition comes over; secrets are entered again here. */
export function CopyFromMachine({
  taken,
  onCopy,
}: {
  taken: string[];
  onCopy: (copy: { name: string; server: McpServer }) => void;
}) {
  const machines = useApp((s) => s.machines);
  const [open, setOpen] = useState<string | null>(null);
  const [servers, setServers] = useState<Record<string, McpServer> | null | "unsupported">(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!machines) void loadMachines();
  }, [machines]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setServers(null);
    setError("");
    mcpApi.machine(open).then(
      (result) => {
        if (live) setServers(result.supported ? result.servers : "unsupported");
      },
      (e: unknown) => {
        if (live) setError(errorText(e, t("tools.edit.noAnswer")));
      },
    );
    return () => {
      live = false;
    };
  }, [open]);
  const linked = (machines ?? []).filter((machine) => !machine.local && machine.route !== "none");
  if (!linked.length) return null;
  const show = (environmentId: string) => setOpen(open === environmentId ? null : environmentId);
  return (
    <div className="mt-6">
      <Group title={t("tools.edit.copyFrom")}>
        {linked.map((machine) => (
          <div key={machine.environmentId} className="border-b border-line last:border-0">
            <button
              type="button"
              onClick={() => show(machine.environmentId)}
              aria-expanded={open === machine.environmentId}
              className="flex w-full items-center px-4 py-3 text-left text-[13.5px]"
            >
              <span className="flex-1">{machine.label}</span>
              <span className="text-[12.5px] text-muted">
                {open === machine.environmentId ? t("tools.edit.hide") : t("tools.edit.show")}
              </span>
            </button>
            {open === machine.environmentId && (
              <div className="px-4 pb-3">
                {error ? (
                  <p role="alert" className="text-[13px] text-danger">
                    {error}
                  </p>
                ) : servers === null ? (
                  <div role="status" className="py-2">
                    <Spinner />
                  </div>
                ) : servers === "unsupported" ? (
                  <p className="text-[13px] text-muted">{t("tools.edit.cantShare")}</p>
                ) : !Object.keys(servers).length ? (
                  <p className="text-[13px] text-muted">{t("tools.edit.noneThere")}</p>
                ) : (
                  Object.keys(servers)
                    .sort()
                    .map((name) => (
                      <div key={name} className="flex items-center gap-3 py-1.5">
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px]">
                            {name}
                            {taken.includes(name) && <span className="text-muted"> · {t("tools.edit.hereToo")}</span>}
                          </span>
                          <span className="block truncate font-mono text-[12px] text-muted">
                            {mcpShown(servers[name])}
                          </span>
                        </span>
                        <Pill
                          variant="soft"
                          onClick={() => onCopy({ name, server: withoutSecrets(servers[name]) })}
                          aria-label={t("tools.edit.copyNamed", { name })}
                        >
                          <CopyIcon size={13} /> {t("tools.edit.copy")}
                        </Pill>
                      </div>
                    ))
                )}
              </div>
            )}
          </div>
        ))}
      </Group>
    </div>
  );
}

export function Unsupported({ machine }: { machine?: string }) {
  return (
    <p className="px-1 text-[13px] leading-5 text-muted">
      {machine ? t("tools.edit.unsupportedOn", { machine }) : t("tools.edit.unsupported")}
    </p>
  );
}

/** `children` sit between the server and its switch: the gateway's Sign in or Sign out. */
function ServerRow({
  name,
  summary,
  tag,
  enabled,
  busy,
  needsSignIn,
  command,
  onOpen,
  onToggle,
  children,
}: {
  name: string;
  summary: string;
  tag?: string;
  enabled: boolean;
  busy?: boolean;
  needsSignIn?: boolean;
  /** It runs a command on a computer (a terminal glyph) rather than at an address (the web's). */
  command?: boolean;
  onOpen?: () => void;
  onToggle: (on: boolean) => void;
  children?: React.ReactNode;
}) {
  const labelId = useId();
  return (
    <div className="kf-row kin-mcp-row" data-off={enabled ? undefined : ""}>
      <button type="button" onClick={onOpen} disabled={!onOpen} className="kf-row-main kin-mcp-row-open">
        <Tile size={36}>{toolGlyph(name, { command: command ? "" : undefined }, 17)}</Tile>
        <span className="kf-row-copy">
          <span id={labelId} className="kf-row-title kin-mcp-row-title">
            {name}
            {tag && <Chip>{tag}</Chip>}
            {needsSignIn && <Chip tone="warn">{t("mcp.needsSignIn")}</Chip>}
          </span>
          <span className="kf-row-detail block truncate font-mono text-[11.5px]">{summary}</span>
        </span>
      </button>
      <span className="kf-row-end">
        {children}
        <Switch checked={enabled} onChange={onToggle} labelledBy={labelId} busy={busy} disabled={busy} />
      </span>
    </div>
  );
}

// ---------- A Bot's MCP servers (Details) ----------
export function BotMcpSection({ bot }: { bot: Bot }) {
  const { list, error, reload } = useMcpList();
  const { notices } = useSignInNotices([bot.mainThreadId]);
  const [editing, setEditing] = useState<{ name: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const projectId = bot.projectId;
  // T3's own word on what the Bot's sessions get, re-read with the list.
  // Kept with the list and Bot it answers, so it never speaks for another Bot or an older list.
  const [effective, setEffective] = useState<{
    list: McpList;
    projectId: string;
    servers: McpEffective[] | null;
  } | null>(null);
  useEffect(() => {
    if (!projectId || !list?.supported) return;
    let live = true;
    mcpApi.effective(projectId).then(
      (value) => {
        if (live) setEffective({ list, projectId, servers: value.servers });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, list]);
  if (!projectId || (list && !list.supported)) return null;
  const own = list?.projects[projectId] ?? {};
  const rows = list
    ? [...new Set([...Object.keys(list.servers), ...Object.keys(own)])].sort().flatMap((name) => {
        const local = own[name],
          global = list.servers[name];
        const server = local?.url !== undefined || local?.command !== undefined ? local : global;
        if (!server) return [];
        const ownServer = server === local;
        const live =
          effective?.list === list && effective.projectId === projectId
            ? effective.servers?.find((entry) => entry.name === name)?.enabled
            : undefined;
        return [
          {
            name,
            server,
            ownServer,
            enabled: live ?? (local ?? global).enabled,
            globalEnabled: global?.enabled ?? false,
          },
        ];
      })
    : [];
  const change = async (row: (typeof rows)[number], on: boolean) => {
    setBusy(row.name);
    try {
      // A Bot's own server is saved whole; a global one gets a switch, or none when it matches every Bot.
      if (row.ownServer) await mcpApi.saveForBot(projectId, row.name, asInput(row.server, on));
      else if (on === row.globalEnabled) await mcpApi.inherit(projectId, row.name);
      else await mcpApi.saveForBot(projectId, row.name, { enabled: on });
      await reload();
    } catch (e) {
      toast(errorText(e, t("mcp.changeFailed")));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="details-mcp mb-5">
      <div className="mb-1.5 flex items-center px-1 text-[12.5px] text-muted">
        {t("mcp.title")}
        <button
          onClick={() => setEditing({ name: null })}
          disabled={!list}
          aria-label={t("mcp.addFor", { name: bot.name })}
          className="ml-auto flex min-h-9 items-center gap-1 text-fg disabled:opacity-40"
        >
          <PlusIcon size={14} /> {t("mcp.addShort")}
        </button>
      </div>
      <SignInBanners notices={notices} />
      <Rows className="kin-mcp-rows">
        {!list &&
          (error ? (
            <p role="alert" className="px-4 py-3 text-[13px] text-danger-text">
              {error}
            </p>
          ) : (
            <div role="status" aria-label={t("mcp.title")} className="shimmer-container">
              <BoneRow lead="tile" end={38} />
              <BoneRow lead="tile" end={38} />
            </div>
          ))}
        {list && rows.length === 0 && (
          <p className="px-4 py-3.5 text-[13px] text-muted">{t("mcp.noneBot", { name: bot.name })}</p>
        )}
        {rows.map((row) => (
          <ServerRow
            key={row.name}
            name={row.name}
            summary={serverSummary(row.server)}
            tag={row.ownServer ? `${bot.name} only` : undefined}
            enabled={row.enabled}
            busy={busy === row.name}
            needsSignIn={notices.some((notice) => notice.server === row.name)}
            command={row.server.command !== undefined}
            onOpen={row.ownServer ? () => setEditing({ name: row.name }) : undefined}
            onToggle={(on) => void change(row, on)}
          />
        ))}
      </Rows>
      {editing && (
        <ServerEditor
          projectId={projectId}
          botName={bot.name}
          name={editing.name}
          server={editing.name ? own[editing.name] : undefined}
          taken={rows.map((row) => row.name)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

// ---------- Add / edit ----------
type Variable = { id: number; name: string; value: string; secret: boolean; stored: boolean };
let nextVariableId = 1;
const CREDENTIAL = /auth|token|key|secret|passw|cookie|bearer/i;

function variablesOf(values: McpServer["env"] = {}): Variable[] {
  return Object.entries(values).map(([name, value]) =>
    typeof value === "string"
      ? { id: nextVariableId++, name, value, secret: false, stored: false }
      : { id: nextVariableId++, name, value: "", secret: true, stored: value.stored },
  );
}

/** `environmentId` and `machine` name a paired machine whose T3 takes the server; `targets` are the Bots it can be switched for. */
export function ServerEditor({
  name: existing,
  initialName,
  server,
  taken,
  list,
  reload,
  projectId,
  botName,
  environmentId,
  machine,
  targets,
  onClose,
  onSaved,
}: {
  name: string | null;
  initialName?: string;
  server?: McpServer;
  taken: string[];
  list?: McpList;
  reload?: () => Promise<void>;
  projectId?: string;
  botName?: string;
  environmentId?: string;
  machine?: string;
  targets?: BotTarget[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(existing ?? initialName ?? "");
  const [kind, setKind] = useState<"http" | "stdio">(server?.command !== undefined ? "stdio" : "http");
  const [url, setUrl] = useState(server?.url ?? "");
  const [command, setCommand] = useState(server?.command ?? "");
  const [args, setArgs] = useState((server?.args ?? []).join("\n"));
  const [variables, setVariables] = useState<Variable[]>(() =>
    variablesOf(server?.command !== undefined ? server.env : server?.headers),
  );
  const [oauth, setOauth] = useState(Boolean(server?.oauth));
  const [clientId, setClientId] = useState(server?.oauth?.clientId ?? "");
  const storedClientSecret = typeof server?.oauth?.clientSecret === "object" && server.oauth.clientSecret.stored;
  const [clientSecret, setClientSecret] = useState<Variable>({
    id: 0,
    name: "clientSecret",
    value: "",
    secret: true,
    stored: storedClientSecret,
  });
  const [enabled, setEnabled] = useState(server?.enabled ?? true);
  const [connectedAs, setConnectedAs] = useState(""); // a Connect added the server already (#82)
  const [started, setStarted] = useState(false); // And the server is saved, so the fields stop changing
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  // What stopped a save: a check that couldn't reach the server, or one that needs its sign-in. Both keep
  // "Save anyway" next to the message, because saving an offline or not-yet-signed-in server is still allowed.
  const [problem, setProblem] = useState<{ tone: "error" | "sign-in"; text: string; saveAnyway?: boolean } | null>(
    null,
  );
  const nameError =
    !existing &&
    name &&
    (!/^[a-z][a-z0-9_-]{0,47}$/.test(name)
      ? t("tools.edit.nameRule")
      : name === "t3-code" || name === "t3-code-direct"
        ? t("tools.edit.nameReserved")
        : taken.includes(name)
          ? t("tools.edit.nameTaken")
          : "");
  const update = (id: number, patch: Partial<Variable>) =>
    setVariables((list) => list.map((v) => (v.id === id ? { ...v, ...patch } : v)));
  const valueOf = (v: Variable): McpValueInput | null =>
    v.stored ? { stored: true } : v.secret ? (v.value ? { secret: v.value } : null) : v.value;

  const input = (): McpServerInput => {
    const values: Record<string, McpValueInput> = {};
    for (const v of variables) {
      if (!v.name.trim()) continue;
      const value = valueOf(v);
      if (value === null) throw new Error(t("tools.edit.valueMissing", { name: v.name.trim() }));
      if (Object.hasOwn(values, v.name.trim())) throw new Error(t("tools.edit.twice", { name: v.name.trim() }));
      values[v.name.trim()] = value;
    }
    if (kind === "stdio")
      return {
        enabled,
        command: command.trim(),
        args: args
          .split("\n")
          .map((a) => a.trim())
          .filter(Boolean),
        env: values,
      };
    const secret = valueOf(clientSecret);
    if (oauth && !clientId.trim()) throw new Error(t("tools.edit.clientIdMissing"));
    // A stored secret, or one left behind on the machine a server was copied from, needs a value here.
    if (oauth && server?.oauth?.clientSecret !== undefined && !secret)
      throw new Error(storedClientSecret ? t("tools.edit.newSecretMissing") : t("tools.edit.secretMissing"));
    return {
      enabled,
      url: url.trim(),
      headers: values,
      ...(oauth ? { oauth: { clientId: clientId.trim(), ...(secret ? { clientSecret: secret } : {}) } } : {}),
    };
  };
  const check = async (body: McpServerInput) => {
    setChecking(true);
    setProblem(null);
    setNotice("");
    try {
      const result = await mcpApi.verify(name, body, projectId, environmentId);
      const stored = result.withheld?.length ? ` ${t("tools.edit.storedUnread")}` : "";
      if (result.status === "auth-required") {
        // Reachable, but a Bot can't use it until someone signs in. That is the user's call to save.
        setProblem({
          tone: "sign-in",
          text: `${t("tools.edit.needsSignIn", { reason: result.message ?? t("tools.edit.needsSignInWhy") })}${stored}`,
          saveAnyway: true,
        });
      } else {
        setNotice(
          result.status === "skipped"
            ? (result.message ?? t("tools.edit.offUnchecked"))
            : `${t("tools.edit.found", { count: result.toolCount })}${stored}`,
        );
      }
      return result;
    } catch (e) {
      setProblem({ tone: "error", text: errorText(e, t("tools.edit.verifyFailed")), saveAnyway: true });
      return null;
    } finally {
      setChecking(false);
    }
  };
  const save = async (force = false) => {
    if (busy || checking) return;
    setProblem(null);
    setNotice("");
    let body: McpServerInput;
    try {
      body = input();
    } catch (e) {
      setProblem({ tone: "error", text: errorText(e, t("tools.edit.checkFields")) });
      return;
    }
    // A server that is off never needs a live handshake. A check that fails, or one that asks for a sign-in,
    // stops here with "Save anyway" beside the message: that button skips the check it already failed.
    if (!force && body.enabled !== false) {
      const result = await check(body);
      if (result === null || result.status === "auth-required") return;
    }
    setBusy(true);
    try {
      if (projectId) await mcpApi.saveForBot(projectId, name, body, environmentId);
      else await mcpApi.save(name, body, environmentId);
      onSaved();
    } catch (e) {
      setProblem({ tone: "error", text: errorText(e, t("tools.edit.saveFailed")) });
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      if (projectId) await mcpApi.inherit(projectId, name, environmentId);
      else await mcpApi.remove(name, environmentId);
      onSaved();
    } catch (e) {
      setProblem({ tone: "error", text: errorText(e, t("tools.edit.removeFailed")) });
      setBusy(false);
    }
  };
  const ready = name && !nameError && (kind === "http" ? /^https?:\/\/\S+$/i.test(url.trim()) : command.trim());
  const label = kind === "http" ? t("tools.edit.header") : t("tools.edit.variable");
  // The same region is always mounted and only its text changes, so a screen reader hears the busy line and
  // the result without the region appearing already populated.
  const status = busy ? t("connectors.saving") : checking ? t("connectors.checking") : notice;
  // A result, or "Save anyway", belongs to the values it checked: any edit makes it stale.
  useEffect(() => {
    setProblem(null);
    setNotice("");
  }, [name, kind, url, command, args, variables, oauth, clientId, clientSecret, enabled]);
  // While a check or save runs, the dialog stays open and its fields stay as they were sent.
  return (
    <Modal
      onClose={() => {
        if (!busy && !checking) onClose();
      }}
      title={
        existing
          ? machine
            ? t("tools.edit.onMachine", { name: existing, machine })
            : existing
          : projectId
            ? t("tools.edit.addFor", { name: botName ?? "" })
            : machine
              ? t("tools.edit.addOn", { machine })
              : t("connectors.add.title")
      }
      className="kin-cx-dialog w-[min(560px,calc(var(--screen-w)*0.94))]"
    >
      <form
        className="dialog-body flex flex-1 flex-col gap-4 p-4 sm:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy && !checking) void save();
        }}
      >
        <fieldset disabled={busy || checking || started} className="contents">
          {!existing && (
            <Field label={t("tools.edit.name")} hint={nameError || t("tools.edit.nameHint")} error={Boolean(nameError)}>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value.trim())}
                placeholder="work-docs" // i18n-ok
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                className="settings-input w-full"
              />
            </Field>
          )}
          <div
            role="radiogroup"
            aria-label={t("tools.edit.type")}
            className="flex gap-1 rounded-full bg-card p-1 text-[13px]"
          >
            {(
              [
                ["http", t("tools.url")],
                ["stdio", t("tools.command")],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={kind === value}
                onClick={() => {
                  if (value !== kind) {
                    setKind(value);
                    setVariables([]);
                  }
                }}
                className={`h-8 flex-1 rounded-full ${kind === value ? "bg-elevated shadow-sm" : "text-muted"}`}
              >
                {text}
              </button>
            ))}
          </div>
          {kind === "http" ? (
            <Field label={t("tools.url")}>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/mcp" // i18n-ok
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                className="settings-input w-full"
              />
            </Field>
          ) : (
            <>
              <Field label={t("tools.command")}>
                <input
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx" // i18n-ok
                  autoCapitalize="off"
                  spellCheck={false}
                  className="settings-input w-full"
                />
              </Field>
              <Field label={t("tools.edit.args")} hint={t("tools.edit.argsHint")}>
                <textarea
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                  rows={3}
                  placeholder={"-y\nexample-mcp"}
                  spellCheck={false}
                  className="settings-input w-full py-2 font-mono text-[13px]"
                />
              </Field>
            </>
          )}
          <div>
            <div className="mb-1.5 text-[13px]">
              {kind === "http" ? t("tools.edit.headers") : t("tools.edit.variables")}
            </div>
            <div className="flex flex-col gap-2">
              {variables.map((v) => (
                <VariableRow
                  key={v.id}
                  variable={v}
                  label={label}
                  onChange={(patch) => update(v.id, patch)}
                  onRemove={() => setVariables((list) => list.filter((x) => x.id !== v.id))}
                />
              ))}
              <button
                type="button"
                onClick={() =>
                  setVariables((list) => [
                    ...list,
                    { id: nextVariableId++, name: "", value: "", secret: false, stored: false },
                  ])
                }
                className="flex h-9 items-center gap-1.5 self-start rounded-full px-2 text-[13px] text-muted hover:text-fg"
              >
                <PlusIcon size={14} /> {t(kind === "http" ? "tools.edit.addHeader" : "tools.edit.addVariable")}
              </button>
            </div>
          </div>
          {kind === "http" &&
            (oauth ? (
              <div className="flex flex-col gap-2 rounded-2xl bg-card p-3">
                <div className="flex items-center text-[13px]">
                  {t("tools.edit.oauth")}
                  <button
                    type="button"
                    onClick={() => setOauth(false)}
                    className="ml-auto text-[12.5px] text-muted hover:text-fg"
                  >
                    {t("connectors.tool.remove")}
                  </button>
                </div>
                <p className="text-[12px] leading-5 text-muted">{t("tools.edit.oauthHint")}</p>
                <input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  aria-label="Client ID" // i18n-ok
                  placeholder="Client ID" // i18n-ok
                  autoCapitalize="off"
                  spellCheck={false}
                  className="settings-input w-full"
                />
                <SecretInput
                  variable={clientSecret}
                  label="Client secret" // i18n-ok
                  onChange={(patch) => setClientSecret((v) => ({ ...v, ...patch }))}
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setOauth(true)}
                className="flex h-9 items-center gap-1.5 self-start rounded-full px-2 text-[13px] text-muted hover:text-fg"
              >
                <KeyRoundIcon size={14} /> {t("tools.edit.ownOauth")}
              </button>
            ))}
          <label className="flex items-center gap-3 text-[13.5px]">
            <span className="flex-1">{t("connectors.tool.on")}</span>
            <Switch checked={enabled} onChange={setEnabled} label={t("connectors.tool.on")} />
          </label>
        </fieldset>
        {/* a URL that asks for a sign-in gets Connect here, before any bot needs it (#82). */}
        {!existing && !projectId && !machine && kind === "http" && (started || (name && !nameError && ready)) && (
          <OAuthConnect
            address={url}
            name={name}
            environmentId={environmentId}
            build={(client) => ({
              ...input(),
              enabled: true,
              ...(client
                ? {
                    oauth: {
                      clientId: client.clientId,
                      ...(client.clientSecret ? { clientSecret: { secret: client.clientSecret } } : {}),
                    },
                  }
                : {}),
            })}
            choice={{ mode: "all" }}
            targets={[]}
            onAdded={() => setStarted(true)}
            onDone={setConnectedAs}
          />
        )}
        {existing && list && reload && server && targets && (
          <WhichBots
            name={existing}
            server={server}
            list={list}
            reload={reload}
            targets={targets}
            environmentId={environmentId}
            unsaved={enabled !== server.enabled}
          />
        )}
        <div className={status ? "flex items-center gap-2 text-[13px] text-muted" : "sr-only"}>
          {(busy || checking) && <Spinner />}
          <div role="status" aria-live="polite" aria-atomic="true">
            {status}
          </div>
        </div>
        {problem && (
          <div
            role="alert"
            className={`flex flex-col gap-2 rounded-2xl border border-line px-3.5 py-3 text-[13px] leading-5 sm:flex-row sm:items-center ${problem.tone === "sign-in" ? "text-attention" : "text-danger"}`}
          >
            <span className="min-w-0 flex-1 break-words">{problem.text}</span>
            {problem.saveAnyway && (
              <Pill
                variant="soft"
                onClick={() => void save(true)}
                disabled={busy || checking}
                className="min-h-11 w-full justify-center sm:w-auto"
              >
                {t("tools.edit.saveAnyway")}
              </Pill>
            )}
          </div>
        )}
        {enabled && <p className="text-[12px] leading-5 text-muted">{t("tools.edit.verifyHint")}</p>}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          {existing && (
            <Pill
              variant="ghost"
              onClick={() => void remove()}
              disabled={busy || checking}
              className="min-h-11 w-full justify-center text-danger sm:w-auto"
            >
              <TrashIcon size={14} />{" "}
              <span className="block min-w-0 truncate">
                {projectId ? t("tools.edit.removeFrom", { name: botName ?? "" }) : t("connectors.tool.remove")}
              </span>
            </Pill>
          )}
          <div className="flex gap-2 sm:ml-auto">
            <Pill
              variant="ghost"
              onClick={() => {
                let body: McpServerInput;
                try {
                  body = input();
                } catch (e) {
                  setProblem({ tone: "error", text: errorText(e, t("tools.edit.checkFields")) });
                  return;
                }
                void check(body);
              }}
              disabled={!ready || busy || checking}
              className="min-h-11 flex-1 justify-center sm:flex-none"
            >
              {t("tools.edit.test")}
            </Pill>
            <Pill
              variant="soft"
              onClick={onClose}
              disabled={busy || checking}
              className="min-h-11 flex-1 justify-center sm:flex-none"
            >
              {t("connectors.cancel")}
            </Pill>
          </div>
          {connectedAs ? (
            <Pill onClick={onSaved} className="min-h-11 w-full justify-center sm:w-auto">
              {t("tools.done")}
            </Pill>
          ) : (
            <Pill
              type="submit"
              disabled={!ready || busy || checking || started}
              className="min-h-11 w-full justify-center sm:w-auto"
            >
              {busy ? t("connectors.saving") : enabled ? t("tools.edit.verify") : t("connectors.save")}
            </Pill>
          )}
        </div>
        <p className="text-[12px] leading-5 text-muted">
          <LockIcon size={12} className="mr-1 inline align-[-1px]" />
          {machine ? t("tools.edit.secretsOn", { machine }) : t("tools.edit.secrets")}
        </p>
      </form>
    </Modal>
  );
}

/** Which Bots get a global server: a switch per Bot, saved at once as that Bot's own setting (T3's per-project switch). */
/** Disabled while the server's own switch has an unsaved change: each Bot's switch is kept relative to the saved one. */
function WhichBots({
  name,
  server,
  list,
  reload,
  targets,
  environmentId,
  unsaved,
}: {
  name: string;
  server: McpServer;
  list: McpList;
  reload: () => Promise<void>;
  targets: BotTarget[];
  environmentId?: string;
  unsaved: boolean;
}) {
  const bots = [...targets].sort((a, b) => a.bot.name.localeCompare(b.bot.name));
  const [busy, setBusy] = useState<string | null>(null);
  if (!bots.length) return null;
  const change = async (projectId: string, on: boolean) => {
    setBusy(projectId);
    try {
      if (on === server.enabled) await mcpApi.inherit(projectId, name, environmentId);
      else await mcpApi.saveForBot(projectId, name, { enabled: on }, environmentId);
      await reload();
    } catch (e) {
      toast(errorText(e, t("connectors.tool.changeFailed")));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div>
      <div className="mb-1.5 text-[13px]">
        {t("tools.edit.whichBots")}
        {unsaved && <span className="text-muted"> · {t("tools.edit.saveFirst")}</span>}
      </div>
      <div className="kf-card overflow-hidden">
        {bots.map(({ bot, projectId }) => {
          const own = list.projects[projectId]?.[name];
          const replaced = own?.url !== undefined || own?.command !== undefined;
          const labelId = `mcp-bot-${projectId}`;
          return (
            <div
              key={projectId}
              className="flex min-h-12 items-center gap-3 border-b border-line px-3.5 py-2 last:border-0"
            >
              <span id={labelId} className="min-w-0 flex-1 truncate text-[13.5px]">
                {bot.name}
              </span>
              {replaced ? (
                <span className="text-[12.5px] text-muted">{t("tools.edit.ownOne", { name })}</span>
              ) : (
                <Switch
                  checked={own?.enabled ?? server.enabled}
                  onChange={(on) => void change(projectId, on)}
                  labelledBy={labelId}
                  busy={busy === projectId}
                  disabled={unsaved || busy === projectId}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-[13px]">
      {label}
      {children}
      {hint && <span className={`text-[12px] ${error ? "text-danger" : "text-muted"}`}>{hint}</span>}
    </label>
  );
}

function VariableRow({
  variable: v,
  label,
  onChange,
  onRemove,
}: {
  variable: Variable;
  label: string;
  onChange: (patch: Partial<Variable>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-2xl bg-card p-2.5">
      <div className="flex items-center gap-2">
        <input
          value={v.name}
          disabled={v.stored}
          onChange={(e) =>
            onChange({ name: e.target.value, ...(CREDENTIAL.test(e.target.value) && !v.value ? { secret: true } : {}) })
          }
          aria-label={t("tools.edit.nameOf", { label })}
          placeholder={t("tools.edit.name")}
          autoCapitalize="off"
          spellCheck={false}
          className="settings-input min-w-0 flex-1 font-mono text-[13px]"
        />
        <label className="flex shrink-0 items-center gap-1.5 text-[12.5px] text-muted">
          <Checkbox checked={v.secret} disabled={v.stored} onChange={(e) => onChange({ secret: e.target.checked })} />
          {t("tools.edit.secret")}
        </label>
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("connectors.tool.removeNamed", { name: v.name || label.toLowerCase() })}
          className="kf-hit grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg"
        >
          <TrashIcon size={14} />
        </button>
      </div>
      {v.secret ? (
        <SecretInput variable={v} label={t("tools.edit.valueOf", { name: v.name || label })} onChange={onChange} />
      ) : (
        <input
          value={v.value}
          onChange={(e) => onChange({ value: e.target.value })}
          aria-label={t("tools.edit.valueOf", { name: v.name || label })}
          placeholder={t("tools.edit.valueHint", { example: "${ENV_VAR}" })}
          autoCapitalize="off"
          spellCheck={false}
          className="settings-input w-full font-mono text-[13px]"
        />
      )}
    </div>
  );
}

/** A write-only value: "Stored" with Replace, or a password field that is sent once and never read back. */
function SecretInput({
  variable: v,
  label,
  onChange,
}: {
  variable: Variable;
  label: string;
  onChange: (patch: Partial<Variable>) => void;
}) {
  if (v.stored)
    return (
      <div className="flex h-[34px] items-center gap-2 px-1 text-[13px]">
        <LockIcon size={13} className="text-muted" />
        <span className="flex-1 text-muted">{t("tools.edit.stored")}</span>
        <button
          type="button"
          onClick={() => onChange({ stored: false, value: "" })}
          aria-label={t("tools.edit.replaceNamed", { name: label })}
          className="text-[13px] text-fg hover:underline"
        >
          {t("tools.edit.replace")}
        </button>
      </div>
    );
  return (
    <input
      type="password"
      value={v.value}
      onChange={(e) => onChange({ value: e.target.value })}
      aria-label={label}
      placeholder={t("tools.edit.pasteSecret")}
      autoComplete="off"
      spellCheck={false}
      className="settings-input w-full"
    />
  );
}

// ---------- Sign-in ----------
export function SignInBanners({ notices: all }: { notices: McpSignInNotice[] }) {
  const [open, setOpen] = useState<McpSignInNotice | null>(null);
  // (#72) One banner for an app, however many chats asked (it was one per chat); signing in answers them all.
  const notices = [...new Map(all.map((notice) => [notice.server, notice])).values()];
  if (!notices.length && !open) return null;
  return (
    <div className="mb-4 flex flex-col gap-2">
      {notices.map((notice) => (
        <div key={notice.server} className="kf-card kin-mcp-signin" data-tone="warn">
          <Row
            lead={
              <Tile size={36} tint="warn">
                <KeyRoundIcon size={17} />
              </Tile>
            }
            title={notice.server}
            detail={t("mcp.needsSignInWord")}
            end={<Pill onClick={() => setOpen(notice)}>{t("mcp.signIn")}</Pill>}
          />
        </div>
      ))}
      {open && <McpSignInDialog notice={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** One sign-in: how to start it, ask whether it finished elsewhere, and finish it with the pasted address. */
type SignInFlow = {
  start: () => Promise<{ authorizationUrl: string | null }>;
  check: () => Promise<boolean>;
  complete: (callbackUrl: string) => Promise<unknown>;
  /** Once, when the server is signed in. */
  signedIn: () => void;
};

/**
 * T3's flow: approve in a browser. The agent takes the answer on a localhost page of its own machine (T3 can't
 * send it to Kinbot), so when the browser is on that machine the agent finishes by itself and this dialog
 * notices. Anywhere else, such as a phone or a paired machine's sign-in, that page won't load and its address
 * is pasted here instead.
 */
function SignInDialog({
  server,
  flow,
  elsewhere,
  onClose,
}: {
  server: string;
  flow: SignInFlow;
  elsewhere?: boolean;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [paste, setPaste] = useState(
    () => Boolean(elsewhere) || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches),
  );
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const done = () => {
    flow.signedIn();
    toast(t("sheet.signedIn", { app: server }));
    onClose();
  };
  useEffect(() => {
    let live = true;
    flow.start().then(
      (result) => {
        if (!live) return;
        if (result.authorizationUrl === null) done();
        else {
          setUrl(result.authorizationUrl);
          setBusy(false);
        }
      },
      (e: unknown) => {
        if (live) {
          setError(errorText(e, t("sheet.startFailed")));
          setBusy(false);
        }
      },
    );
    return () => {
      live = false;
    };
    // Starts once per dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Once the page is open, ask every few seconds (and on coming back to this tab) whether the agent finished.
  useEffect(() => {
    if (!opened || busy) return;
    let live = true,
      asking = false;
    const ask = () => {
      if (asking || document.visibilityState === "hidden") return;
      asking = true;
      flow
        .check()
        .then(
          (signedIn) => {
            if (live && signedIn) done();
          },
          () => {},
        )
        .finally(() => {
          asking = false;
        });
    };
    const timer = setInterval(ask, 3000);
    const stop = setTimeout(() => clearInterval(timer), 10 * 60_000);
    window.addEventListener("focus", ask);
    return () => {
      live = false;
      clearInterval(timer);
      clearTimeout(stop);
      window.removeEventListener("focus", ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, busy]);
  const finish = async () => {
    setBusy(true);
    setError("");
    try {
      await flow.complete(callback.trim());
      setCallback("");
      done();
    } catch (e) {
      setError(errorText(e, t("sheet.finishFailed")));
      setBusy(false);
    }
  };
  return (
    <Modal
      onClose={onClose}
      title={t("sheet.title", { app: server })}
      className="kin-cx-dialog w-[min(480px,calc(var(--screen-w)*0.94))]"
    >
      <form
        className="dialog-body flex flex-1 flex-col gap-4 p-4 sm:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (callback.trim() && !busy) void finish();
        }}
      >
        {!url && busy && (
          <div role="status" className="flex items-center gap-2 text-[13px] text-muted">
            <Spinner /> {t("sheet.starting")}
          </div>
        )}
        {url && (
          <>
            <p className="text-[13.5px] leading-5">
              {t("sheet.approve")}
              {!paste && ` ${t("sheet.finishes")}`}
            </p>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpened(true)}
              className="flex h-10 items-center justify-center gap-1.5 rounded-full bg-pill text-[13.5px] font-medium text-pill-fg"
            >
              {t("sheet.openPage")} <ExternalLinkIcon size={14} />
            </a>
            {opened && !paste && (
              <div role="status" className="flex items-center gap-2 text-[13px] text-muted">
                <Spinner /> {t("sheet.waitingApprove")}
              </div>
            )}
            {paste ? (
              <div className="flex flex-col gap-2">
                <p className="text-[13px] leading-5 text-muted">{t("sheet.pasteHint")}</p>
                <input
                  value={callback}
                  onChange={(e) => setCallback(e.target.value)}
                  aria-label={t("sheet.pasteLabel")}
                  placeholder="http://localhost:…/callback?code=…" // i18n-ok
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="settings-input w-full"
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setPaste(true)}
                className="self-start text-[13px] text-muted underline-offset-2 hover:text-fg hover:underline"
              >
                {t("sheet.didntLoad")}
              </button>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Pill variant="soft" onClick={onClose}>
            {t("connectors.cancel")}
          </Pill>
          {url && paste && (
            <Pill type="submit" disabled={!callback.trim() || busy}>
              {busy ? t("sheet.finishing") : t("sheet.finish")}
            </Pill>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** An agent session's own sign-in, from T3's notice in a conversation. */
export function McpSignInDialog({ notice, onClose }: { notice: McpSignInNotice; onClose: () => void }) {
  const flow: SignInFlow = {
    start: () => mcpApi.signInStart(notice),
    check: () => mcpApi.signInCheck(notice).then((result) => result.signedIn),
    complete: (callbackUrl) => mcpApi.signInComplete(notice, callbackUrl),
    signedIn: () => {
      markSignedIn(notice);
      markServerSignedIn(notice.server, notice.environmentId ?? null);
    }, // (#72) One app, one answer: its other chats' notices are answered too
  };
  // (#72) From a phone over remote access Kinbot signs in itself and comes back to the address the person is on; here, T3's own sign-in.
  // A chat on another machine is about that machine's server, which Kinbot's sign-in (this machine's servers only) must not answer.
  const legacy = <SignInDialog server={notice.server} flow={flow} onClose={onClose} />;
  if (notice.environmentId) return legacy;
  return (
    <SignInSheet
      server={notice.server}
      bots={botsWaitingOn(notice.server)}
      legacy={() => legacy}
      onSignedIn={() => {
        markServerSignedIn(notice.server);
        notifyMcpChange();
      }}
      onClose={onClose}
    />
  );
}

/** T3's Labs MCP Gateway: one sign-in per server and machine, which every session there then uses. */
export function GatewaySignInDialog({
  server,
  environmentId,
  onClose,
}: {
  server: string;
  environmentId?: string;
  onClose: () => void;
}) {
  const flow: SignInFlow = {
    start: () => mcpApi.gatewaySignInStart(server, environmentId),
    check: () => mcpApi.gateway(environmentId).then((gateway) => gatewaySignIn({ gateway }, server) === "signed-in"),
    complete: (callbackUrl) => mcpApi.gatewaySignInComplete(server, callbackUrl, environmentId),
    // Every open list re-reads who is signed in.
    signedIn: () => {
      markServerSignedIn(server);
      notifyMcpChange();
    },
  };
  // (#72) a server on another machine is signed in there, the usual way; here, over remote access, Kinbot comes back to the address the person is on.
  const legacy = () => (
    <SignInDialog server={server} flow={flow} elsewhere={Boolean(environmentId)} onClose={onClose} />
  );
  if (environmentId) return legacy();
  // (#72) No chat here whose agent could sign in: on the computer, a server T3's gateway can't sign in (Labs off) is signed in by Kinbot.
  return (
    <SignInSheet
      server={server}
      bots={botsWaitingOn(server)}
      onThisComputer
      legacy={legacy}
      onSignedIn={() => {
        markServerSignedIn(server);
        notifyMcpChange();
      }}
      onClose={onClose}
    />
  );
}

/** The chat card for T3's notice: the server, what it needs and a Sign in button (the seal says Kinbot drew it). */
export function McpSignInCard({ notice }: { notice: McpSignInNotice }) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(() => signedInSince(notice));
  useEffect(() => onMcpChange(() => setSignedIn(signedInSince(notice))), [notice]);
  // The chat's bot wears its own colour here, never the theme's accent (a bot's surface is the bot's).
  const color = useApp((s) => (s.selected ? s.bots[s.selected]?.color : undefined));
  return (
    <RowCard
      data-kin-trusted=""
      data-phase={signedIn ? "connected" : "ready"}
      tone="bot"
      color={color}
      tile={
        <IconTile tint={signedIn ? "neutral" : "tint"}>
          <KeyRoundIcon size={18} />
        </IconTile>
      }
      title={t("signin.mcp.title")} // Kinbot's words; the server's name came from a config file, so it is shown as data
      subtitle={
        <>
          <SaidValue value={notice.server} cap={60} /> · {signedIn ? t("signin.mcp.done") : t("signin.mcp.needs")}
        </>
      }
      aside={
        !signedIn && (
          <>
            <RequestSeal />
            <Pill onClick={() => setOpen(true)} className="rich-primary rich-row-action">
              {t("signin.action.signIn")}
            </Pill>
          </>
        )
      }
    >
      {open && <McpSignInDialog notice={notice} onClose={() => setOpen(false)} />}
    </RowCard>
  );
}
