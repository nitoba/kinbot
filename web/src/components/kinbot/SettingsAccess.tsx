// Settings › Computer (board "07 · Settings · Computer"): what the bots' desktop is, its address and how bots drive it,
// and this computer's details. The address and the note are rows here so they save the way every other field does. The
// Vault, Machines and Remote access have their own files (SettingsVault, SettingsMachines, SettingsRemote).
import { BlocksIcon, CpuIcon, FolderIcon, MousePointerIcon, PlugIcon, ServerIcon } from "../../icons";
import { useState } from "react";
import type { Settings } from "../../lib/types";
import { changeSettings, saveSettings, useApp } from "../../store";
import { ConnectApps } from "../ConnectApps";
import { EnvironmentError, useEnvironment } from "../SettingsDialog";
import { Pill } from "../ui";
import { ActionRow, FieldStatus, Setting, SettingsCard, TextSetting } from "./SettingRows";
import { Bone, Chip, Row, Tile } from "./finish";
import { Hero } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";
import { t } from "../../lib/i18n";

/** What stops a remote desktop address from being saved, in the gateway's own terms (http or https, no sign-in in the address). */
export function desktopAddressProblem(value: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return t("computer.addressScheme");
  } catch {
    return t("computer.addressFull");
  }
  return null;
}

function UseT3Browser() {
  const field = useFieldSave();
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <FieldStatus field={field} />
      <Pill variant="soft" onClick={() => void field.run(() => saveSettings({ desktop: null }))}>
        {t("computer.useT3")}
      </Pill>
    </span>
  );
}

function ComputerCard() {
  const { state, retry } = useEnvironment();
  const botsRoot = useApp((s) => s.botsRoot);
  const connection = useApp((s) => s.connection);
  return (
    <>
      {state.kind === "error" && <EnvironmentError retry={retry} />}
      <SettingsCard title={t("computer.thisComputer")}>
        <Setting id="computer.info">
          <Chip tone={connection === "open" ? "ok" : "warn"} dot>
            {connection === "open"
              ? t("computer.connected")
              : connection === "connecting"
                ? t("computer.connecting")
                : t("computer.disconnected")}
          </Chip>
        </Setting>
        <Row
          lead={
            <Tile>
              <ServerIcon size={19} />
            </Tile>
          }
          title={state.kind === "ready" ? state.value.label : t("computer.server")}
          end={t("computer.thisComputer")}
        />
        <Row
          lead={
            <Tile>
              <FolderIcon size={19} />
            </Tile>
          }
          title={t("computer.botsFolder")}
          end={
            botsRoot ? <span className="kin-path font-mono text-[12.5px]">{botsRoot}</span> : t("computer.notReported")
          }
        />
        <Row
          lead={
            <Tile>
              <CpuIcon size={19} />
            </Tile>
          }
          title={t("computer.runtime")}
          end={
            state.kind === "loading" ? (
              <Bone width={120} height={10} radius={5} />
            ) : state.kind === "ready" ? (
              `T3 Code ${state.value.serverVersion}`
            ) : (
              t("computer.unavailable")
            )
          }
        />
      </SettingsCard>
    </>
  );
}

/** What the bots' desktop is right now: T3's browser, or the remote desktop whose address is saved below. */
function DesktopCard({ desktop }: { desktop: Settings["desktop"] }) {
  const host = (() => {
    try {
      return desktop ? new URL(desktop.url).host : "";
    } catch {
      return desktop?.url ?? "";
    }
  })();
  return (
    <Hero
      tint="var(--bot)"
      art={<ScreenArt address={host} />}
      title={desktop ? t("computer.usesRemote") : t("computer.usesT3")}
      action={desktop && <UseT3Browser />}
    >
      {desktop ? t("computer.shows", { host }) : t("computer.addRemote")}
    </Hero>
  );
}

/** A small screen with the bot's pointer at work on it. Decoration. */
function ScreenArt({ address }: { address: string }) {
  return (
    <span aria-hidden="true" className="kin-access-screen">
      <span className="kin-access-screen-bar">
        <i />
        <i />
        <i />
        <span>{address}</span>
      </span>
      <span className="kin-access-screen-page">
        <i />
        <i />
        <i />
        <b />
      </span>
      <MousePointerIcon size={18} className="kin-access-screen-pointer" />
    </span>
  );
}

function RemoteDesktop({ desktop }: { desktop: Settings["desktop"] }) {
  return (
    <SettingsCard title={t("computer.connection")}>
      <TextSetting
        id="computer.desktop"
        label={t("computer.address")}
        type="url"
        className="w-72 max-w-full font-mono"
        value={desktop?.url ?? ""}
        // i18n-ok: an example address
        placeholder="https://my-server.ts.net:6080/vnc.html?autoconnect=1&resize=scale"
        check={desktopAddressProblem}
        save={(url) =>
          changeSettings((settings) => ({ desktop: url ? { url, howTo: settings?.desktop?.howTo ?? "" } : null }))
        }
      />
      <TextSetting
        id="computer.desktop-how"
        label={t("computer.how")}
        multiline
        className="w-72 max-w-full"
        value={desktop?.howTo ?? ""}
        placeholder={t("computer.howPlaceholder")}
        check={() => (desktop ? null : t("computer.addFirst"))}
        save={(howTo) =>
          changeSettings((settings) => (settings?.desktop ? { desktop: { url: settings.desktop.url, howTo } } : null))
        }
      />
    </SettingsCard>
  );
}

export function ComputerSection({ settings }: { settings: Settings }) {
  const [apps, setApps] = useState(false);
  return (
    <>
      <DesktopCard desktop={settings.desktop ?? null} />
      <RemoteDesktop desktop={settings.desktop ?? null} />
      <ComputerCard />
      <SettingsCard>
        <ActionRow
          id="computer.connectors"
          icon={<BlocksIcon size={19} />}
          onClick={() => useApp.setState({ settingsSection: "connectors" })}
        />
        <ActionRow id="computer.connect-apps" icon={<PlugIcon size={19} />} onClick={() => setApps(true)} />
      </SettingsCard>
      {
        apps && (
          <ConnectApps onClose={() => setApps(false)} />
        ) /* No onBack: it would only close, a second way out beside × */
      }
    </>
  );
}
