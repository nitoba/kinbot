// fork: the "System" sections of the Settings page: Updates, Usage stats and Beta.
import type { Settings } from "../../lib/types";
import { changeSettings } from "../../store";
import { BETA_FEATURES, onOtherProfile, T3Version } from "../SettingsDialog";
import { UpdatesPane } from "../RemoteAccess";
import { UsageStatsPane } from "../UsageStats";
import { SettingBlock, SettingsCard, SwitchSetting } from "./SettingRows";

export function UpdatesSection() {
  return (
    <SettingBlock id="updates.version">
      <UpdatesPane t3={<T3Version />} />
    </SettingBlock>
  );
}

export function UsageStatsSection() {
  return (
    <SettingBlock id="usage-stats.share">
      <UsageStatsPane />
    </SettingBlock>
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
