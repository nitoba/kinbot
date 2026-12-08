// fork: which component draws which Settings section.
import type { SectionId } from "../../lib/fork/settingsModel";
import type { Settings } from "../../lib/types";
import { BotsSection, ModelsSection, PermissionsSection } from "./SettingsBots";
import { ConnectorsSection } from "./ConnectorsSection";
import { ComputerSection, MachinesSection, RemoteAccessSection, VaultSection } from "./SettingsAccess";
import { BetaSection, UpdatesSection, UsageStatsSection } from "./SettingsSystem";
import { AppearanceSection, GeneralSection, NotificationsSection } from "./SettingsYou";

export function SectionBody({ id, settings }: { id: SectionId; settings: Settings }) {
  switch (id) {
    case "general":
      return <GeneralSection settings={settings} />;
    case "appearance":
      return <AppearanceSection settings={settings} />;
    case "notifications":
      return <NotificationsSection />;
    case "bots":
      return <BotsSection />;
    case "permissions":
      return <PermissionsSection settings={settings} />;
    case "models":
      return <ModelsSection settings={settings} />;
    case "connectors":
      return <ConnectorsSection />;
    case "vault":
      return <VaultSection />;
    case "machines":
      return <MachinesSection />;
    case "remote-access":
      return <RemoteAccessSection />;
    case "computer":
      return <ComputerSection settings={settings} />;
    case "updates":
      return <UpdatesSection />;
    case "usage-stats":
      return <UsageStatsSection />;
    case "beta":
      return <BetaSection settings={settings} />;
  }
}
