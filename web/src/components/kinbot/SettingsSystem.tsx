// The "System" sections of the Settings page: Usage stats and Beta (Updates has its own file, SettingsUpdates). Usage
// stats (board "07 · Settings · Usage stats") is the switch, the exact JSON of the next ping, and the install it belongs to.
import { ExternalLinkIcon, HashIcon, SendIcon } from "../../icons";
import { useEffect, useState } from "react";
import { api, type TelemetryStatus } from "../../lib/api";
import type { Settings } from "../../lib/types";
import { changeSettings, toast } from "../../store";
import { BETA_FEATURES, onOtherProfile } from "../SettingsDialog";
import { PRIVACY_URL, blockedText } from "../UsageStats";
import { Pill, Switch } from "../ui";
import { Bone, BoneFace, BoneRows, BoneText, ErrorNote, Inset, Loading, Row, Rows, Section, Tile } from "./finish";
import { KinbotMark } from "./KinbotMark";
import { Hero } from "./SettingsKit";
import { entryOf, SettingsCard, SwitchSetting, Target } from "./SettingRows";
import { getLocale, t } from "../../lib/i18n";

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
    <Section
      title={t("stats.preview.title")}
      action={
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="kf-btn" data-pill="ghost">
          {/* i18n-ok: a file name */}
          PRIVACY.md <ExternalLinkIcon size={13} aria-hidden="true" />
        </a>
      }
    >
      {state.kind === "error" ? (
        <ErrorNote>{t("stats.preview.failed")}</ErrorNote>
      ) : (
        <div className="settings-card p-2">
          <Inset className="kin-code-well scroll-thin">
            <Loading
              loading={state.kind === "loading"}
              label={t("stats.preview.building")}
              skeleton={<BoneText lines={9} width="62%" />}
            >
              {state.kind === "ready" && (
                <pre aria-label={t("stats.preview.label")} className="font-mono text-[12px] leading-[1.7]">
                  <Json text={state.json} />
                </pre>
              )}
            </Loading>
          </Inset>
        </div>
      )}
    </Section>
  );
}

/** JSON with its names quiet and its values in colour, so what is sent can be read at a glance. */
function Json({ text }: { text: string }) {
  return (
    <>
      {text.split(/("(?:[^"\\]|\\.)*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/).map((part, index) =>
        index % 2 ? (
          <span key={index} data-json={part.endsWith(":") ? "name" : part.startsWith('"') ? "text" : "value"}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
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
      toast(cause instanceof Error ? cause.message : t("stats.saveFailed"));
    } finally {
      setBusy(false);
    }
  };
  if (error)
    return (
      <Target id="usage-stats.share">
        <ErrorNote>{t("stats.loadFailed")}</ErrorNote>
      </Target>
    );
  if (!status)
    return (
      <Target id="usage-stats.share">
        <Loading
          loading
          label={t("stats.loading")}
          skeleton={
            <>
              <div className="kf-card kin-hero">
                <div className="kin-hero-main">
                  <BoneFace size={64} />
                  <div className="kin-hero-copy flex flex-col gap-3">
                    <Bone width={280} height={18} radius={8} className="max-w-full" />
                    <Bone width={240} height={10} radius={5} className="max-w-full" />
                  </div>
                  <Bone width={38} height={22} radius={11} />
                </div>
              </div>
              <div className="mb-3 flex h-9 items-end">
                <Bone width={150} height={13} radius={6} className="mb-1.5" />
              </div>
              <div className="settings-card mb-8 p-2">
                <Inset className="kin-code-well">
                  <BoneText lines={9} width="62%" />
                </Inset>
              </div>
              <BoneRows rows={2} end={60} />
            </>
          }
        >
          {null}
        </Loading>
      </Target>
    );
  const lastSent = status.lastSentAt ? new Date(status.lastSentAt).toLocaleString(getLocale()) : t("stats.never");
  const lastNote =
    status.enabled && !status.endpoint
      ? t("stats.noCollector")
      : status.lastError && status.enabled
        ? t("stats.lastFailed")
        : undefined;
  const entry = entryOf("usage-stats.share");
  return (
    <>
      <Target id="usage-stats.share">
        <Hero
          tint={status.enabled ? "var(--bot)" : undefined}
          art={<KinbotMark size={64} mood={status.enabled ? "happy" : "idle"} follow />}
          title={entry.label}
          action={
            <Switch
              checked={status.enabled}
              disabled={busy || !!status.blockedBy}
              onChange={(on) => {
                if (!busy && !status.blockedBy) void act(() => api.setTelemetry(on));
              }}
              label={t("stats.share")}
            />
          }
        >
          {entry.helper}
          {status.blockedBy && <span className="block text-warn-text">{blockedText(status.blockedBy)}</span>}
        </Hero>
      </Target>
      <PingPreview key={status.installId} />
      <Section title={t("stats.thisInstall")}>
        <Rows>
          <Row
            lead={
              <Tile>
                <SendIcon size={19} />
              </Tile>
            }
            title={t("stats.lastSent")}
            detail={lastNote}
            end={<span className="tabular-nums">{lastSent}</span>}
          />
          <Row
            lead={
              <Tile>
                <HashIcon size={19} />
              </Tile>
            }
            title={t("stats.installId")}
            detail={<span className="font-mono text-[12px]">{status.installId}</span>}
            end={
              <Pill variant="soft" loading={busy} onClick={() => void act(api.resetTelemetryId)}>
                {busy ? t("stats.resetting") : t("stats.reset")}
              </Pill>
            }
          />
        </Rows>
      </Section>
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
          label={entryOf(`beta.${feature.key}`).label}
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
