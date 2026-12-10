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
import { t } from "../../lib/i18n";

const TONE: Record<Machine["status"], PillTone> = { online: "ok", asleep: "warn", unreachable: "off", expired: "off" };

function MachineRow({ machine }: { machine: Machine }) {
  const Icon = machine.laptop ? LaptopIcon : ServerIcon;
  const details = [
    machine.local
      ? t("machines.this")
      : machine.status === "online"
        ? t("machines.justNow")
        : t("machines.lastSeen", { when: ago(machine.lastSeenAt).toLowerCase() }),
    machine.t3Version ? `T3 Code ${machine.t3Version}` : "T3 version unknown",
    machine.kinbotVersion ? `Kinbot ${machine.kinbotVersion}` : machine.local ? null : t("machines.noKinbot"),
    machine.tailscaleHost ? "Tailscale" : null,
    machine.canHandoff ? t("machines.handoff") : null,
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
              {t("machines.runs")}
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
      toast(cause instanceof Error ? cause.message : t("machines.removeFailed"));
    } finally {
      setBusy(false);
    }
  };
  const makeCode = async () => {
    setBusy(true);
    try {
      setJoinCode(await api.clusterCreateJoinCode());
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("machines.codeFailed"));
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
      toast(t("machines.joined"));
      reload();
      void refreshBots();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("machines.joinFailed"));
    } finally {
      setBusy(false);
    }
  };
  const syncNow = async () => {
    setBusy(true);
    try {
      const { results } = await api.clusterSync();
      const ok = results.filter((result) => !result.error).length;
      toast(results.length ? t("machines.synced", { ok, count: results.length }) : t("machines.noPeers"));
      reload();
      void refreshBots();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("machines.syncFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group title={t("machines.syncTitle")} hint={t("machines.syncText")}>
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
                {peer.url} ·{" "}
                {peer.lastError
                  ? peer.lastError
                  : t("machines.syncedWhen", { when: ago(peer.lastSyncedAt).toLowerCase() })}
              </span>
            }
            end={
              removing === peer.url ? (
                <span
                  role="group"
                  aria-label={t("machines.removeAsk", { name: peer.label })}
                  className="flex items-center gap-2"
                >
                  <span className="text-[12.5px] text-text-subtle">{t("machines.stops")}</span>
                  <Pill variant="ghost" autoFocus onClick={() => setRemoving(null)}>
                    {t("machines.cancel")}
                  </Pill>
                  <Pill variant="danger" disabled={busy} onClick={() => void removePeer(peer.url)}>
                    {t("machines.remove")}
                  </Pill>
                </span>
              ) : (
                <Pill variant="ghost" disabled={busy} onClick={() => setRemoving(peer.url)}>
                  {t("machines.remove")}
                </Pill>
              )
            }
          />
        ))}
        {joinCode && (
          <div className="border-b border-line px-4 py-3 text-[12.5px]">
            <div className="text-text-subtle">{t("machines.enterCode")}</div>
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
              aria-label={t("machines.peerUrl")}
              value={address}
              onChange={(event) => setPeerUrl(event.target.value)}
              // i18n-ok: an example address
              placeholder="https://truenas.ts.net:8443"
              className="settings-input min-w-48 flex-1"
            />
            <input
              aria-label={t("machines.joinCode")}
              value={codeInput}
              onChange={(event) => setCodeInput(event.target.value)}
              // i18n-ok: the shape of a code
              placeholder="TB-XXXXXX-..."
              className="settings-input w-44 font-mono"
            />
            <Pill type="submit" disabled={busy || !address.trim() || !codeInput.trim()}>
              {busy ? t("machines.joining") : t("machines.join")}
            </Pill>
            <Pill variant="ghost" type="button" onClick={() => setJoining(false)}>
              {t("machines.cancel")}
            </Pill>
          </form>
        )}
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Pill variant="soft" disabled={busy} onClick={() => void makeCode()}>
            {t("machines.generate")}
          </Pill>
          <Pill variant="soft" disabled={busy} onClick={() => setJoining((value) => !value)}>
            {t("machines.joinAnother")}
          </Pill>
          {cluster.peers.length > 0 && (
            <Pill variant="ghost" disabled={busy} onClick={() => void syncNow()}>
              <RefreshCwIcon size={13} aria-hidden="true" /> {t("machines.syncNow")}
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
        <Notice title={t("machines.noShare")}>{t("machines.needs019")}</Notice>
      )}
      <Target id="machines.linked">
        <Group
          title={t("machines.linked")}
          action={
            <Pill variant="soft" aria-expanded={linking} onClick={() => setLinking((value) => !value)}>
              <PlusIcon size={15} aria-hidden="true" /> {t("machines.link")}
            </Pill>
          }
        >
          {linking && (
            <div className="kin-swap mb-3 rounded-[14px] bg-fill-1 px-4 py-3 text-[12.5px] leading-5 text-text-subtle">
              {t("machines.linkBefore")} <code>t3 auth pairing create</code> {t("machines.linkAfter")}
            </div>
          )}
          {machines === null ? (
            <RowsSkeleton rows={2} label={t("machines.loading")} />
          ) : (
            <Panel>
              {list.map((machine) => (
                <MachineRow key={machine.environmentId} machine={machine} />
              ))}
              {list.length === 1 && <p className="px-4 py-3.5 text-[12.5px] text-text-subtle">{t("machines.none")}</p>}
            </Panel>
          )}
        </Group>
      </Target>
      <Target id="machines.work">
        <Group
          title={t("machines.where")}
          action={field.state.kind !== "idle" ? <FieldStatus field={field} /> : undefined}
        >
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
