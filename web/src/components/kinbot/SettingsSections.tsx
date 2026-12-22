// Which component draws which Settings section.
import type { SectionId } from "../../lib/kinbot/settingsModel";
import type { Settings } from "../../lib/types";
import { BotsSection } from "./SettingsBotsPage";
import { BotAppsPage } from "./BotApps";
import { ModelsSection, PermissionsSection } from "./SettingsBots";
import { UsageSection } from "./UsageSection";
import { RouterSection } from "./RouterSection";
import { ConnectorsSection } from "./ConnectorsSection";
import { ComputerSection } from "./SettingsAccess";
import { MachinesSection } from "./SettingsMachines";
import { RemoteAccessSection } from "./SettingsRemote";
import { ChannelsSection } from "./SettingsChannels";
import { VaultSection } from "./SettingsVault";
import { BetaSection, UpdatesSection, UsageStatsSection } from "./SettingsSystem";
import { NotificationsSection } from "./SettingsNotifications";
import { VoiceSection } from "./SettingsVoice";
import { AppearanceSection } from "./SettingsAppearance";
import { GeneralSection } from "./SettingsYou";
import { AccountSection } from "./account/SettingsAccount";
import { OrganizationSection } from "./OrganizationSettings";
import { PeopleSection } from "./people/PeopleSettings";
import { OrgLogSection } from "./people/OrgLog";
import { TeamUsageSection } from "./people/TeamUsage";
import { RolesSection } from "./people/RolesSettings";

export function SectionBody({
  id,
  settings,
  narrow,
  bot,
}: {
  id: SectionId;
  settings: Settings;
  narrow?: boolean;
  /** ("Acesso fino") The bot whose Apps and tools page is open. */
  bot?: string | null;
}) {
  switch (id) {
    case "account":
      return <AccountSection settings={settings} narrow={narrow} />;
    case "organization":
      return <OrganizationSection />;
    case "people":
      return <PeopleSection />;
    case "roles":
      return <RolesSection />;
    case "team-usage":
      return <TeamUsageSection />;
    case "log":
      return <OrgLogSection />;
    case "general":
      return <GeneralSection settings={settings} />;
    case "appearance":
      return <AppearanceSection settings={settings} />;
    case "notifications":
      return <NotificationsSection />;
    case "voice":
      return <VoiceSection />;
    case "bots":
      return bot ? <BotAppsPage key={bot} slug={bot} /> : <BotsSection />;
    case "permissions":
      return <PermissionsSection settings={settings} narrow={narrow} />;
    case "models":
      return <ModelsSection settings={settings} />;
    case "usage":
      return <UsageSection />;
    case "room-router":
      return <RouterSection />;
    case "connectors":
      return <ConnectorsSection />;
    case "vault":
      return <VaultSection />;
    case "machines":
      return <MachinesSection />;
    case "remote-access":
      return <RemoteAccessSection />;
    case "channels":
      return <ChannelsSection narrow={narrow} />;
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
