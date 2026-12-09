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
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      return "Use an http or https address, without a username or password.";
  } catch {
    return "Enter a full web address, like https://my-server.ts.net:6080/vnc.html.";
  }
  return null;
}

function UseT3Browser() {
  const field = useFieldSave();
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <FieldStatus field={field} />
      <Pill variant="soft" onClick={() => void field.run(() => saveSettings({ desktop: null }))}>
        Use T3's browser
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
      <SettingsCard title="This computer">
        <Setting id="computer.info">
          <StatusPill tone={connection === "open" ? "ok" : "warn"} dot>
            {connection === "open" ? "Connected" : connection === "connecting" ? "Connecting" : "Disconnected"}
          </StatusPill>
        </Setting>
        <InfoRow title={state.kind === "ready" ? state.value.label : "Server"}>This computer</InfoRow>
        <InfoRow title="Bots folder">{botsRoot || "Not reported"}</InfoRow>
        <InfoRow title="Agent runtime">
          {state.kind === "loading"
            ? "Loading…"
            : state.kind === "ready"
              ? `T3 Code ${state.value.serverVersion}`
              : "Unavailable"}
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
              {desktop ? "Bots use a remote desktop" : "Bots use T3's browser"}
            </div>
            <p className="mt-1 text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">
              {desktop
                ? `The Computer view shows ${host}.`
                : "Add a remote desktop address below to show a desktop your bots share, such as noVNC on a virtual screen, in the Computer view."}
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
    <SettingsCard title="Connection">
      <TextSetting
        id="computer.desktop"
        label="Remote desktop address"
        type="url"
        className="w-72 max-w-full font-mono"
        value={desktop?.url ?? ""}
        placeholder="https://my-server.ts.net:6080/vnc.html?autoconnect=1&resize=scale"
        check={desktopAddressProblem}
        save={(url) =>
          changeSettings((settings) => ({ desktop: url ? { url, howTo: settings?.desktop?.howTo ?? "" } : null }))
        }
      />
      <TextSetting
        id="computer.desktop-how"
        label="How Bots drive the remote desktop"
        multiline
        className="w-72 max-w-full"
        value={desktop?.howTo ?? ""}
        placeholder="How Bots drive it, e.g. Chrome over CDP at http://127.0.0.1:9333; other apps with DISPLAY=:20 xdotool and scrot."
        check={() => (desktop ? null : "Add the remote desktop address first.")}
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
