// Settings › Machines (board "07 · Settings · Machines"): the linked computers as rows with their state, a "Link a
// computer" help, where coding work runs, and the failover cluster. It does what Kinbot's `MachinesPane` did: list the
// machines T3 links or Tailscale finds, pair one directly (or with a code) and unpair it, choose the preferred machine and
// where work goes while it's away, and join, sync and leave the Kinbot nodes of a cluster.
import { LaptopIcon, PlusIcon, RefreshCwIcon, ServerIcon } from "../../icons";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { Machine } from "../../lib/types";
import { loadMachines, refreshBots, saveSettings, toast, useApp } from "../../store";
import { MACHINE_STATUS } from "../MachineBadge";
import { CodingWorkRows, PairRow, ROUTE, ago } from "../MachinesPane";
import { Pill } from "../ui";
import { FieldStatus, Target } from "./SettingRows";
import { Group, IconTile, ListRow, Notice, Panel, RowsSkeleton, StatusPill, type PillTone } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

const TONE: Record<Machine["status"], PillTone> = { online: "ok", asleep: "warn", unreachable: "off", expired: "off" };

function MachineRow({ machine }: { machine: Machine }) {
  const Icon = machine.laptop ? LaptopIcon : ServerIcon;
  const details = [
    machine.local
      ? "This computer"
      : machine.status === "online"
        ? "Seen just now"
        : `Last seen ${ago(machine.lastSeenAt).toLowerCase()}`,
    machine.t3Version ? `T3 Code ${machine.t3Version}` : "T3 version unknown",
    machine.kinbotVersion ? `Kinbot ${machine.kinbotVersion}` : machine.local ? null : "No Kinbot detected",
    machine.tailscaleHost ? "Tailscale" : null,
    machine.canHandoff ? "Handoff ready" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const route = machine.local ? null : ROUTE[machine.route];
  return (
    <ListRow
      data-machine={machine.environmentId}
      data-machine-status={machine.status}
      lead={
        <IconTile className={machine.status === "online" ? undefined : "opacity-70"}>
          <Icon size={17} />
        </IconTile>
      }
      title={
        <>
          <span className="truncate">{machine.label}</span>
          {machine.local && (
            <span className="rounded-md bg-fill-2 px-1.5 py-px text-[11.5px] font-normal text-text-subtle">
              Runs Kinbot
            </span>
          )}
        </>
      }
      sub={
        <>
          {details}
          {route && <span className="block">{route}</span>}
        </>
      }
      end={
        <>
          {!machine.local && <PairRow machine={machine} />}
          <StatusPill tone={TONE[machine.status]} dot>
            {MACHINE_STATUS[machine.status]}
          </StatusPill>
        </>
      }
    />
  );
}

type Cluster = {
  enabled: boolean;
  peers: Array<{ id: string; label: string; url: string; lastSyncedAt: string | null; lastError: string | null }>;
};

/** Failover between Kinbot nodes: a one-time code on one, the code and address on the other, then Sync. */
function ClusterSync({ machines }: { machines: Machine[] }) {
  const [cluster, setCluster] = useState<Cluster | null>(null);
  const [joinCode, setJoinCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [joining, setJoining] = useState(false);
  const [peerUrl, setPeerUrl] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const reload = () =>
    void api
      .clusterStatus()
      .then(setCluster)
      .catch(() => {});
  useEffect(() => {
    let live = true;
    api
      .clusterStatus()
      .then((value) => live && setCluster(value))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  // The address offered is the first linked computer that runs Kinbot, until the person types another.
  const offered = machines.find((machine) => !machine.local && machine.kinbotUrl)?.kinbotUrl ?? "";
  const address = peerUrl || offered;

  if (!cluster?.enabled) return null;

  const removePeer = async (url: string) => {
    setBusy(true);
    try {
      await api.clusterRemovePeer(url);
      setRemoving(null);
      reload();
    } catch (cause) {
      // The node stays in the list: it was not removed.
      toast(cause instanceof Error ? cause.message : "Couldn't remove that node");
    } finally {
      setBusy(false);
    }
  };
  const makeCode = async () => {
    setBusy(true);
    try {
      setJoinCode(await api.clusterCreateJoinCode());
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Couldn't create join code");
    } finally {
      setBusy(false);
    }
  };
  const submitJoin = async () => {
    setBusy(true);
    try {
      await api.clusterJoin(address.trim(), codeInput.trim());
      setJoining(false);
      setCodeInput("");
      toast("Joined Kinbot failover cluster");
      reload();
      void refreshBots();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Couldn't join node");
    } finally {
      setBusy(false);
    }
  };
  const syncNow = async () => {
    setBusy(true);
    try {
      const { results } = await api.clusterSync();
      const ok = results.filter((result) => !result.error).length;
      toast(
        results.length
          ? `Synced with ${ok}/${results.length} node${results.length === 1 ? "" : "s"}`
          : "No peer nodes to sync yet",
      );
      reload();
      void refreshBots();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Sync failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group
      title="Node sync & failover"
      hint="Sync bot profiles, memory, context snapshots and the encrypted Vault across your Kinbot nodes, so you can keep talking on another machine if one goes offline."
    >
      <Panel>
        {cluster.peers.map((peer) => (
          <ListRow
            key={peer.url}
            lead={
              <IconTile>
                <ServerIcon size={17} />
              </IconTile>
            }
            title={peer.label}
            sub={
              <span className="font-mono text-[11.5px]">
                {peer.url} · {peer.lastError ? peer.lastError : `Synced ${ago(peer.lastSyncedAt).toLowerCase()}`}
              </span>
            }
            end={
              removing === peer.url ? (
                <span role="group" aria-label={`Remove ${peer.label}?`} className="flex items-center gap-2">
                  <span className="text-[12.5px] text-text-subtle">It stops syncing with this node.</span>
                  <Pill variant="ghost" autoFocus onClick={() => setRemoving(null)}>
                    Cancel
                  </Pill>
                  <Pill variant="danger" disabled={busy} onClick={() => void removePeer(peer.url)}>
                    Remove
                  </Pill>
                </span>
              ) : (
                <Pill variant="ghost" disabled={busy} onClick={() => setRemoving(peer.url)}>
                  Remove
                </Pill>
              )
            }
          />
        ))}
        {joinCode && (
          <div className="border-b border-line px-4 py-3 text-[12.5px]">
            <div className="text-text-subtle">Enter this one-time code on your other Kinbot node (valid 10 min):</div>
            <div className="mt-1.5 font-mono text-[14px] font-medium select-all">{joinCode.code}</div>
          </div>
        )}
        {joining && (
          <form
            className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submitJoin();
            }}
          >
            <input
              aria-label="Peer Kinbot HTTPS URL"
              value={address}
              onChange={(event) => setPeerUrl(event.target.value)}
              placeholder="https://truenas.ts.net:8443"
              className="settings-input min-w-48 flex-1"
            />
            <input
              aria-label="Join code"
              value={codeInput}
              onChange={(event) => setCodeInput(event.target.value)}
              placeholder="TB-XXXXXX-..."
              className="settings-input w-44 font-mono"
            />
            <Pill type="submit" disabled={busy || !address.trim() || !codeInput.trim()}>
              {busy ? "Joining…" : "Join"}
            </Pill>
            <Pill variant="ghost" type="button" onClick={() => setJoining(false)}>
              Cancel
            </Pill>
          </form>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Pill variant="soft" disabled={busy} onClick={() => void makeCode()}>
            Generate join code
          </Pill>
          <Pill variant="soft" disabled={busy} onClick={() => setJoining((value) => !value)}>
            Join another node
          </Pill>
          {cluster.peers.length > 0 && (
            <Pill variant="ghost" disabled={busy} onClick={() => void syncNow()}>
              <RefreshCwIcon size={13} aria-hidden="true" /> Sync now
            </Pill>
          )}
        </div>
      </Panel>
    </Group>
  );
}

export function MachinesSection() {
  const machines = useApp((state) => state.machines);
  const settings = useApp((state) => state.settings);
  const field = useFieldSave();
  const [state, setState] = useState<{ loading: boolean; linksSupported: boolean }>({
    loading: true,
    linksSupported: true,
  });
  const [linking, setLinking] = useState(false);
  useEffect(() => {
    void loadMachines(true).then((result) =>
      setState({ loading: false, linksSupported: result?.linksSupported ?? false }),
    );
  }, []);
  const list = machines ?? [];
  return (
    <>
      {!state.loading && !state.linksSupported && (
        <Notice title="This T3 Code doesn't share its linked machines">
          It needs T3 Code 0.1.9 or later. Machines in T3_ENVIRONMENTS_FILE still work.
        </Notice>
      )}
      <Target id="machines.linked">
        <Group
          title="Linked computers"
          action={
            <Pill variant="soft" aria-expanded={linking} onClick={() => setLinking((value) => !value)}>
              <PlusIcon size={15} aria-hidden="true" /> Link a computer
            </Pill>
          }
        >
          {linking && (
            <div className="kin-swap mb-3 rounded-[14px] bg-fill-1 px-4 py-3 text-[12.5px] leading-5 text-text-subtle">
              Link it in T3 Code (Settings → Connections → Linked environments) and it shows up here. Full-access links
              connect directly in one click; a pairing code from <code>t3 auth pairing create</code> works too.
            </div>
          )}
          {machines === null ? (
            <RowsSkeleton rows={2} label="Loading machines" />
          ) : (
            <Panel>
              {list.map((machine) => (
                <MachineRow key={machine.environmentId} machine={machine} />
              ))}
              {list.length === 1 && (
                <p className="px-4 py-3.5 text-[12.5px] text-text-subtle">
                  No other machines yet. Link one and it shows up here.
                </p>
              )}
            </Panel>
          )}
        </Group>
      </Target>
      <Target id="machines.work">
        <Group title="Where work runs" action={field.state.kind !== "idle" ? <FieldStatus field={field} /> : undefined}>
          <Panel>
            <CodingWorkRows
              inSettings
              value={settings?.codingWork ?? null}
              machines={list}
              onChange={(codingWork) => void field.run(() => saveSettings({ codingWork }))}
            />
          </Panel>
        </Group>
      </Target>
      <ClusterSync machines={list} />
    </>
  );
}
