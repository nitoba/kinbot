// Settings → Machines: every machine T3 links or Tailscale discovers, zero-code direct pairing
// via T3's peerLinks.pairClient, where Bots do coding work, and Kinbot peer-node sync/failover.
import { useEffect, useState } from "react";
import clsx from "clsx";
import { LaptopIcon, RefreshCwIcon, ServerIcon, SparklesIcon } from "../icons";
import { api } from "../lib/api";
import type { CodingMachine, CodingWork, Machine } from "../lib/types";
import { Group, Row, Select } from "./SettingsParts";
import { Pill, Spinner } from "./ui";
import { MACHINE_STATUS, machineDot } from "./MachineBadge";
import { loadMachines, refreshBots, toast, useApp } from "../store";
import { fmt, t } from "../lib/i18n";
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>

export const LOCAL: CodingMachine = {
  environmentId: "local",
  get label() {
    return t("words.thisMachine");
  },
};

// Ago, ROUTE and PairRow are exported for the Settings page (components/kinbot/SettingsMachines.tsx)
export function ago(at: string | null) {
  if (!at) return t("machines.ago.never");
  const minutes = Math.round((Date.now() - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes)) return t("machines.ago.never");
  if (minutes < 2) return t("machines.ago.now");
  if (minutes < 60) return t("machines.ago.min", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("machines.ago.hours", { count: hours });
  return fmt.date(new Date(at), "date");
}

export const ROUTE: Record<Machine["route"], string> = {
  get local() {
    return t("machines.route.local");
  },
  get direct() {
    return t("machines.route.direct");
  },
  get linked() {
    return t("machines.route.linked");
  },
  get none() {
    return t("machinesUi.notLinked");
  },
};

/** A machine select for "Where coding work runs": this machine, or one T3 links. */
export function MachineSelect({
  label,
  value,
  onChange,
  machines,
  allowEmpty,
  inSettings,
}: {
  label: string;
  value: CodingMachine | null;
  onChange: (machine: CodingMachine | null) => void;
  machines: Machine[];
  allowEmpty?: string;
  inSettings?: boolean;
}) {
  const options: CodingMachine[] = [
    LOCAL,
    ...machines.filter((m) => !m.local).map((m) => ({ environmentId: m.environmentId, label: m.label })),
  ];
  // A saved machine T3 no longer lists stays selectable, so the setting isn't lost without a word.
  if (value && !options.some((o) => o.environmentId === value.environmentId))
    options.push({ ...value, label: t("machinesUi.notLinkedName", { label: value.label }) });
  const change = (id: string) => onChange(options.find((option) => option.environmentId === id) ?? null);
  if (inSettings) {
    const pairs: (readonly [string, string])[] = options.map((option) => [
      option.environmentId,
      option.environmentId === LOCAL.environmentId ? t("machines.thisMachine") : option.label,
    ]);
    if (allowEmpty !== undefined) pairs.unshift(["", allowEmpty]);
    return (
      <Select label={label} className="max-w-48" value={value?.environmentId ?? ""} onChange={change} options={pairs} />
    );
  }
  // The app's list, not the browser's <select>
  return (
    <ListSelect
      aria-label={label}
      value={value?.environmentId ?? ""}
      onChange={change}
      className="h-8 max-w-48 rounded-lg border border-line bg-elevated px-2 text-[13px]"
      options={[
        ...(allowEmpty !== undefined ? [{ value: "", label: allowEmpty }] : []),
        ...options.map((option) => ({ value: option.environmentId, label: option.label })),
      ]}
    />
  );
}

/** Preferred machine, and where work goes while it's away. `inherit` adds "use the default" (per Bot). */
export function CodingWorkRows({
  value,
  onChange,
  machines,
  inherit,
  inSettings,
}: {
  value: CodingWork | null;
  onChange: (work: CodingWork | null) => void;
  machines: Machine[];
  inherit?: string;
  inSettings?: boolean;
}) {
  const custom = !inherit || value !== null;
  const preferred = custom ? (value?.preferred ?? LOCAL) : null;
  return (
    <>
      <Row title={t("machines.preferred")} desc={t("machines.preferred.help")}>
        <MachineSelect
          inSettings={inSettings}
          label={t("machines.preferred")}
          value={preferred}
          machines={machines}
          allowEmpty={inherit}
          onChange={(machine) =>
            onChange(
              machine
                ? {
                    preferred: machine,
                    fallback: machine.environmentId === LOCAL.environmentId ? null : (value?.fallback ?? LOCAL),
                  }
                : null,
            )
          }
        />
      </Row>
      {preferred && preferred.environmentId !== LOCAL.environmentId && (
        <Row title={t("machines.otherwise")} desc={t("machines.otherwise.help", { name: preferred.label })}>
          <MachineSelect
            inSettings={inSettings}
            label={t("machines.fallback")}
            value={value?.fallback ?? LOCAL}
            machines={machines.filter((m) => m.environmentId !== preferred.environmentId)}
            onChange={(machine) => onChange({ preferred, fallback: machine ?? LOCAL })}
          />
        </Row>
      )}
    </>
  );
}

export function PairRow({ machine }: { machine: Machine }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const autoPair = async () => {
    setBusy(true);
    try {
      await api.autoPairMachine(machine.environmentId);
      toast(t("machinesUi.connected", { label: machine.label }));
      await loadMachines(true);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("machinesUi.autoFailed"));
      setOpen(true);
    } finally {
      setBusy(false);
    }
  };
  const pair = async () => {
    setBusy(true);
    try {
      await api.pairMachine(machine.environmentId, code.trim());
      setOpen(false);
      setCode("");
      toast(t("machinesUi.paired", { label: machine.label }));
      await loadMachines(true);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("machinesUi.pairFailed"));
    } finally {
      setBusy(false);
    }
  };
  const unpair = async () => {
    setBusy(true);
    try {
      await api.unpairMachine(machine.environmentId);
      await loadMachines(true);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("machinesUi.unpairFailed"));
    } finally {
      setBusy(false);
    }
  };
  if (machine.paired)
    return (
      <Pill variant="ghost" disabled={busy} onClick={() => void unpair()}>
        {t("machinesUi.unpair")}
      </Pill>
    );
  if (machine.route === "direct") return null;
  if (open) {
    return (
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void pair();
        }}
      >
        <input
          aria-label={t("machinesUi.codeFrom", { label: machine.label })}
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={t("machinesUi.code")}
          className="settings-input w-32"
        />
        <Pill type="submit" disabled={busy || !code.trim()}>
          {busy ? t("machinesUi.pairing") : t("machinesUi.pair")}
        </Pill>
      </form>
    );
  }
  if (machine.canAutoPair) {
    return (
      <div className="flex items-center gap-1.5">
        <Pill variant="soft" disabled={busy} onClick={() => void autoPair()} title={t("machinesUi.direct")}>
          <SparklesIcon size={13} /> {busy ? t("words.connectingMore") : t("words.connect")}
        </Pill>
      </div>
    );
  }
  return (
    <Pill
      variant="soft"
      disabled={machine.status !== "online"}
      onClick={() => setOpen(true)}
      title={machine.status === "online" ? t("machinesUi.showFiles") : t("machinesUi.pairOnline")}
    >
      {t("machinesUi.pair")}
    </Pill>
  );
}

function MachineRow({ machine }: { machine: Machine }) {
  const Icon = machine.laptop ? LaptopIcon : ServerIcon;
  const details = [
    machine.local
      ? t("machines.thisMachine")
      : machine.status === "online"
        ? t("machinesUi.seenNow")
        : t("machinesUi.lastSeen", { when: ago(machine.lastSeenAt).toLowerCase() }),
    machine.t3Version ? t("words.engineVersion", { version: machine.t3Version }) : t("machinesUi.t3Unknown"),
    machine.kinbotVersion
      ? t("machinesUi.kinbotVersion", { version: machine.kinbotVersion })
      : machine.local
        ? null
        : t("machinesUi.noKinbot"),
    machine.tailscaleHost ? t("remoteUi.tailscale") : null,
    machine.canHandoff ? t("machinesUi.handoff") : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className="machine-row flex items-start gap-3 px-5 py-3.5"
      data-machine={machine.environmentId}
      data-machine-status={machine.status}
    >
      <span className="mt-0.5 grid size-8 flex-none place-items-center rounded-[10px] border border-line text-muted">
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[14.5px]">
          <span className="font-medium">{machine.label}</span>
          <span
            className={clsx(
              "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px]",
              machine.status === "online"
                ? "bg-success/15 text-success"
                : machine.status === "asleep"
                  ? "bg-attention/15 text-attention"
                  : "bg-danger/15 text-danger",
            )}
          >
            <span aria-hidden="true" className={clsx("size-1.5 rounded-full", machineDot(machine.status))} />
            {MACHINE_STATUS[machine.status]}
          </span>
        </div>
        <div className="mt-0.5 text-[12.5px] text-muted">{details}</div>
        <div className="mt-0.5 text-[12px] text-muted">{ROUTE[machine.route]}</div>
      </div>
      {!machine.local && <PairRow machine={machine} />}
    </div>
  );
}

function ClusterSyncGroup({ machines }: { machines: Machine[] }) {
  const [cluster, setCluster] = useState<{
    enabled: boolean;
    peers: Array<{ id: string; label: string; url: string; lastSyncedAt: string | null; lastError: string | null }>;
  } | null>(null);
  const [joinCode, setJoinCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [joining, setJoining] = useState(false);
  const [peerUrl, setPeerUrl] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = () =>
    void api
      .clusterStatus()
      .then(setCluster)
      .catch(() => {});
  useEffect(() => {
    reload();
  }, []);

  const candidates = machines.filter((m) => !m.local && m.kinbotUrl);
  useEffect(() => {
    if (!peerUrl && candidates[0]?.kinbotUrl) setPeerUrl(candidates[0].kinbotUrl);
  }, [candidates, peerUrl]);

  if (!cluster?.enabled) return null;

  const makeCode = async () => {
    setBusy(true);
    try {
      setJoinCode(await api.clusterCreateJoinCode());
    } catch (e) {
      toast(e instanceof Error ? e.message : t("machinesUi.joinCodeFailed"));
    } finally {
      setBusy(false);
    }
  };
  const submitJoin = async () => {
    setBusy(true);
    try {
      await api.clusterJoin(peerUrl.trim(), codeInput.trim());
      setJoining(false);
      setCodeInput("");
      toast(t("machinesUi.joined"));
      reload();
      void refreshBots();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("machinesUi.joinFailed"));
    } finally {
      setBusy(false);
    }
  };
  const syncNow = async () => {
    setBusy(true);
    try {
      const { results } = await api.clusterSync();
      const ok = results.filter((r) => !r.error).length;
      toast(results.length ? t("machinesUi.synced", { ok, count: results.length }) : t("machinesUi.noPeers"));
      reload();
      void refreshBots();
    } catch (e) {
      toast(e instanceof Error ? e.message : t("machinesUi.syncFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group title={t("machinesUi.syncTitle")}>
      <div className="px-5 py-3.5 text-[12.5px] text-muted">{t("machinesUi.syncText")}</div>
      {cluster.peers.map((peer) => (
        <div key={peer.url} className="flex items-center gap-3 border-t border-line px-5 py-3 text-[13px]">
          <div className="min-w-0 flex-1">
            <div className="font-medium">{peer.label}</div>
            <div className="truncate font-mono text-[11.5px] text-muted">
              {peer.url} ·{" "}
              {peer.lastError
                ? peer.lastError
                : t("machinesUi.syncedAgo", { when: ago(peer.lastSyncedAt).toLowerCase() })}
            </div>
          </div>
          <Pill variant="ghost" disabled={busy} onClick={() => void api.clusterRemovePeer(peer.url).then(reload)}>
            {t("words.remove")}
          </Pill>
        </div>
      ))}
      {joinCode && (
        <div className="border-t border-line px-5 py-3 text-[12.5px]">
          <div className="text-muted">{t("machinesUi.oneTime")}</div>
          <div className="mt-1.5 select-all font-mono text-[14px] font-medium">{joinCode.code}</div>
        </div>
      )}
      {joining && (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submitJoin();
          }}
        >
          <input
            aria-label={t("machinesUi.peerUrl")}
            value={peerUrl}
            onChange={(e) => setPeerUrl(e.target.value)}
            placeholder="https://truenas.ts.net:8443" // i18n-ok
            className="settings-input min-w-48 flex-1"
          />
          <input
            aria-label={t("machinesUi.joinCode")}
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            placeholder="TB-XXXXXX-..." // i18n-ok
            className="settings-input w-44 font-mono"
          />
          <Pill type="submit" disabled={busy || !peerUrl.trim() || !codeInput.trim()}>
            {busy ? t("machinesUi.joining") : t("machinesUi.join")}
          </Pill>
          <Pill variant="ghost" type="button" onClick={() => setJoining(false)}>
            {t("words.cancel")}
          </Pill>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
        <Pill variant="soft" disabled={busy} onClick={() => void makeCode()}>
          {t("machinesUi.generate")}
        </Pill>
        <Pill variant="soft" disabled={busy} onClick={() => setJoining((v) => !v)}>
          {t("machinesUi.joinAnother")}
        </Pill>
        {cluster.peers.length > 0 && (
          <Pill variant="ghost" disabled={busy} onClick={() => void syncNow()}>
            <RefreshCwIcon size={13} /> {t("machinesUi.syncNow")}
          </Pill>
        )}
      </div>
    </Group>
  );
}

export function MachinesPane({ save }: { save: (patch: { codingWork: CodingWork | null }) => Promise<boolean> }) {
  const machines = useApp((s) => s.machines);
  const settings = useApp((s) => s.settings);
  const [state, setState] = useState<{ loading: boolean; linksSupported: boolean }>({
    loading: true,
    linksSupported: true,
  });
  useEffect(() => {
    void loadMachines(true).then((result) =>
      setState({ loading: false, linksSupported: result?.linksSupported ?? false }),
    );
  }, []);
  const list = machines ?? [];
  return (
    <>
      <p className="mb-4 text-[13px] text-muted">{t("machinesUi.intro")}</p>
      {!state.loading && !state.linksSupported && (
        <div role="note" className="mb-4 rounded-xl bg-active p-3.5 text-[13px] text-muted">
          {t("machinesUi.oldT3")}
        </div>
      )}
      <Group title={t("words.machines")}>
        {machines === null ? (
          <div role="status" className="grid h-20 place-items-center">
            <Spinner />
          </div>
        ) : (
          list.map((machine) => <MachineRow key={machine.environmentId} machine={machine} />)
        )}
        {machines !== null && list.length === 1 && (
          <div className="px-5 py-3.5 text-[12.5px] text-muted">{t("machinesUi.none")}</div>
        )}
      </Group>
      <Group title={t("machinesUi.whereCoding")}>
        <CodingWorkRows
          inSettings
          value={settings?.codingWork ?? null}
          machines={list}
          onChange={(codingWork) => void save({ codingWork })}
        />
      </Group>
      <ClusterSyncGroup machines={list} />
      <p className="text-[12.5px] text-muted">
        {t("machinesUi.chooseStart")} <code>t3 auth pairing create</code> {t("machinesUi.chooseEnd")}
      </p>
    </>
  );
}
