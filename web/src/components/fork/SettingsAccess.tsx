// fork: the "Access" sections of the Settings page: Vault, Machines, Remote access and Computer. The Vault, the machines
// list, the ways in and the MCP servers are Threebot's own panes, put inside the page; the computer's details and the
// remote desktop are rows here so they save the way every other field does.
import { Blocks, Plug } from "lucide-react";
import { useState } from "react";
import { clsx } from "clsx";
import type { Settings } from "../../lib/types";
import { changeSettings, saveSettings, useApp } from "../../store";
import { ConnectApps } from "../ConnectApps";
import { EnvironmentError, useEnvironment } from "../SettingsDialog";
import { MachinesPane } from "../MachinesPane";
import { RemoteAccessPane } from "../RemoteAccess";
import { VaultPane } from "../Vault";
import { Pill } from "../ui";
import { ActionRow, FieldStatus, Setting, SettingBlock, SettingsCard, TextSetting } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

export function VaultSection() {
  return (
    <SettingBlock id="vault.items">
      <VaultPane />
    </SettingBlock>
  );
}

export function MachinesSection() {
  const field = useFieldSave();
  return (
    <SettingBlock id="machines.linked">
      {field.state.kind !== "idle" && (
        <div className="mb-3 pl-1">
          <FieldStatus field={field} />
        </div>
      )}
      <MachinesPane save={(patch) => field.run(() => saveSettings(patch))} />
    </SettingBlock>
  );
}

export function RemoteAccessSection() {
  return (
    <SettingBlock id="remote.ways">
      <RemoteAccessPane />
    </SettingBlock>
  );
}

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
      <SettingsCard>
        <Setting id="computer.info">
          <span
            className={clsx(
              "shrink-0 rounded-full px-2.5 py-1 text-[12px]",
              connection === "open" ? "bg-success-bg text-success-text" : "bg-warn-bg text-warn-text",
            )}
          >
            {connection === "open" ? "Connected" : connection === "connecting" ? "Connecting" : "Disconnected"}
          </span>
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

function RemoteDesktop({ desktop }: { desktop: Settings["desktop"] }) {
  return (
    <SettingsCard title="Remote desktop">
      <TextSetting
        id="computer.desktop"
        label="Remote desktop address"
        type="url"
        className="w-72 max-w-full"
        value={desktop?.url ?? ""}
        placeholder="https://my-server.ts.net:6080/vnc.html?autoconnect=1&resize=scale"
        check={desktopAddressProblem}
        extra={desktop ? <UseT3Browser /> : undefined}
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
      <ComputerCard />
      <RemoteDesktop desktop={settings.desktop ?? null} />
      <SettingsCard>
        <ActionRow
          id="computer.connectors"
          icon={<Blocks size={17} />}
          onClick={() => useApp.setState({ settingsSection: "connectors" })}
        />
        <ActionRow id="computer.connect-apps" icon={<Plug size={17} />} onClick={() => setApps(true)} />
      </SettingsCard>
      {
        apps && (
          <ConnectApps onClose={() => setApps(false)} />
        ) /* fork: no onBack: it would only close, a second way out beside × */
      }
    </>
  );
}
