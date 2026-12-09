// The "System" sections of the Settings page: Usage stats and Beta (Updates has its own file, SettingsUpdates). Usage
// stats (board "07 · Settings · Usage stats") is the switch, the exact JSON of the next ping, and the install it belongs to.
import { ExternalLinkIcon } from "../../icons";
import { useEffect, useState } from "react";
import { api, type TelemetryStatus } from "../../lib/api";
import type { Settings } from "../../lib/types";
import { changeSettings, toast } from "../../store";
import { BETA_FEATURES, onOtherProfile } from "../SettingsDialog";
import { PRIVACY_URL, blockedText } from "../UsageStats";
import { Pill, Switch } from "../ui";
import { ListRow, Group, Notice, Panel } from "./SettingsKit";
import { ShimmerText, Skeleton } from "./Shimmer";
import { Setting, SettingsCard, SwitchSetting, Target } from "./SettingRows";

export { UpdatesSection } from "./SettingsUpdates";

type Preview = { kind: "loading" } | { kind: "ready"; json: string } | { kind: "error" };

/** The exact JSON of the next ping, gathered when it mounts (the page keys it by install ID, so a reset gathers it again). */
function PingPreview() {
  const [state, setState] = useState<Preview>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    api
      .telemetryPreview()
      .then((value) => live && setState({ kind: "ready", json: JSON.stringify(value, null, 2) }))
      .catch(() => live && setState({ kind: "error" }));
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="mb-6">
      <Panel>
        <div className="px-4 py-3.5">
          <div className="mb-2 flex items-center gap-3">
            <h3 className="flex-1 text-[13.5px] font-medium">What would be sent today</h3>
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12.5px] text-text-subtle hover:text-fg"
            >
              PRIVACY.md <ExternalLinkIcon size={12} aria-hidden="true" />
            </a>
          </div>
          {state.kind === "loading" && (
            <div role="status" aria-label="Building the preview" className="shimmer-container flex flex-col gap-2 py-1">
              <Skeleton width="62%" height={10} radius={4} />
              <Skeleton width="48%" height={10} radius={4} />
              <Skeleton width="70%" height={10} radius={4} />
            </div>
          )}
          {state.kind === "error" && (
            <p role="alert" className="text-[12.5px] text-danger-text">
              Couldn't build the preview.
            </p>
          )}
          {state.kind === "ready" && (
            <pre
              aria-label="Next usage stats ping"
              className="scroll-thin max-h-72 overflow-auto font-mono text-[12px] leading-[1.6] text-fg/90"
            >
              {state.json}
            </pre>
          )}
        </div>
      </Panel>
    </div>
  );
}

export function UsageStatsSection() {
  const [status, setStatus] = useState<TelemetryStatus | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.telemetry().then(setStatus, () => setError(true));
  }, []);
  const act = async (change: () => Promise<TelemetryStatus>) => {
    setBusy(true);
    try {
      setStatus(await change());
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Couldn't save");
    } finally {
      setBusy(false);
    }
  };
  if (error)
    return (
      <Target id="usage-stats.share">
        <Notice tone="danger">
          <span role="alert">Couldn't load usage stats settings.</span>
        </Notice>
      </Target>
    );
  if (!status)
    return (
      <Target id="usage-stats.share">
        <div role="status" aria-label="Loading usage stats" className="shimmer-container">
          <Panel>
            <div className="flex min-h-[66px] items-center gap-4 px-4 py-3">
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton width={200} height={11} radius={5} />
                <Skeleton width={320} height={9} radius={4} />
              </div>
              <Skeleton width={38} height={22} radius={11} />
            </div>
          </Panel>
        </div>
      </Target>
    );
  const lastSent = status.lastSentAt ? new Date(status.lastSentAt).toLocaleString() : "Never";
  const lastNote =
    status.enabled && !status.endpoint
      ? "This version has no collector set up yet, so nothing is sent."
      : status.lastError && status.enabled
        ? "Last try didn't go through. It tries again tomorrow."
        : undefined;
  return (
    <>
      <div className="mb-6">
        <Panel>
          <Setting id="usage-stats.share">
            <Switch
              checked={status.enabled}
              disabled={busy || !!status.blockedBy}
              onChange={(on) => {
                if (!busy && !status.blockedBy) void act(() => api.setTelemetry(on));
              }}
              label="Share anonymous usage stats"
            />
          </Setting>
        </Panel>
        {status.blockedBy && <p className="mt-2 pl-1 text-[12.5px] text-warn-text">{blockedText(status.blockedBy)}</p>}
      </div>
      <PingPreview key={status.installId} />
      <Group title="This install">
        <Panel>
          <ListRow
            className="min-h-[58px]"
            title="Last sent"
            sub={lastNote}
            end={<span className="text-[12.5px] text-text-subtle">{lastSent}</span>}
          />
          <ListRow
            className="min-h-[58px]"
            title="Install ID"
            sub={<span className="font-mono">{status.installId}</span>}
            end={
              <Pill variant="soft" disabled={busy} onClick={() => void act(api.resetTelemetryId)}>
                {busy ? <ShimmerText>Resetting…</ShimmerText> : "Reset"}
              </Pill>
            }
          />
        </Panel>
      </Group>
    </>
  );
}

export function BetaSection({ settings }: { settings: Settings }) {
  const beta: Settings["beta"] = settings.beta ?? { projects: false };
  return (
    <SettingsCard>
      {BETA_FEATURES.filter((feature) => feature.key !== "profiles" || !onOtherProfile()).map((feature) => (
        <SwitchSetting
          key={feature.key}
          id={`beta.${feature.key}`}
          label={feature.title}
          checked={beta[feature.key] === true}
          // Worked out from the settings as they are once every earlier save has landed, so two switches flipped in a row both stay.
          save={(on) =>
            changeSettings((current) => ({ beta: { ...(current?.beta ?? { projects: false }), [feature.key]: on } }))
          }
        />
      ))}
    </SettingsCard>
  );
}
