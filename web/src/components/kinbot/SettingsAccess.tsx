// Settings › Computer (board "07 · Settings · Computer"): what the bots' desktop is, its address and how bots drive it,
// and this computer's details. The address and the note are rows here so they save the way every other field does. The
// Vault, Machines and Remote access have their own files (SettingsVault, SettingsMachines, SettingsRemote).
import { BlocksIcon, MonitorIcon, PlugIcon } from "../../icons";
import { useState } from "react";
import type { Settings } from "../../lib/types";
import { changeSettings, saveSettings, useApp } from "../../store";
import { ConnectApps } from "../ConnectApps";
import { EnvironmentError, useEnvironment } from "../SettingsDialog";
import { Pill } from "../ui";
import { ActionRow, FieldStatus, Setting, SettingsCard, TextSetting } from "./SettingRows";
import { Panel, StatusPill } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";
import { t } from "../../lib/i18n";

function InfoRow({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-3 last:border-b-0">
      <div className="min-w-0 flex-1 basis-[160px] text-[13.5px] font-medium">{title}</div>
      <div className="min-w-0 text-[12.5px] text-text-subtle [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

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
          <StatusPill tone={connection === "open" ? "ok" : "warn"} dot>
            {connection === "open"
              ? t("computer.connected")
              : connection === "connecting"
                ? t("computer.connecting")
                : t("computer.disconnected")}
          </StatusPill>
        </Setting>
        <InfoRow title={state.kind === "ready" ? state.value.label : t("computer.server")}>
          {t("computer.thisComputer")}
        </InfoRow>
        <InfoRow title={t("computer.botsFolder")}>{botsRoot || t("computer.notReported")}</InfoRow>
        <InfoRow title={t("computer.runtime")}>
          {state.kind === "loading"
            ? t("computer.loading")
            : state.kind === "ready"
              ? `T3 Code ${state.value.serverVersion}`
              : t("computer.unavailable")}
        </InfoRow>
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
    <div className="mb-7">
      <Panel>
        <div className="flex items-center gap-4 p-4 max-sm:flex-col max-sm:items-stretch">
          <span
            aria-hidden="true"
            className="grid h-24 w-40 shrink-0 place-items-center rounded-xl border border-line bg-app text-text-subtle max-sm:w-full"
          >
            <MonitorIcon size={22} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] leading-5 font-semibold">
              {desktop ? t("computer.usesRemote") : t("computer.usesT3")}
            </div>
            <p className="mt-1 text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">
              {desktop ? t("computer.shows", { host }) : t("computer.addRemote")}
            </p>
          </div>
          {desktop && <UseT3Browser />}
        </div>
      </Panel>
    </div>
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
          icon={<BlocksIcon size={17} />}
          onClick={() => useApp.setState({ settingsSection: "connectors" })}
        />
        <ActionRow id="computer.connect-apps" icon={<PlugIcon size={17} />} onClick={() => setApps(true)} />
      </SettingsCard>
      {
        apps && (
          <ConnectApps onClose={() => setApps(false)} />
        ) /* No onBack: it would only close, a second way out beside × */
      }
    </>
  );
}
