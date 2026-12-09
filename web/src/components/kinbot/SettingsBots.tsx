// The "Bots" group of the Settings page: Permissions and Models (Bots is SettingsBotsPage). The Kinbot parts that stand alone
// (the access level per bot, the rules, the model picker, the plan usage) are reused as they are.
import { useState } from "react";
import {
  ACCESS_LABEL,
  effectiveAccessLevel,
  globalRuntimeMode,
  parseAccessLevel,
} from "../../../../shared/access-level.mts";
import { ChevronLeftIcon, ChevronRightIcon } from "../../icons";
import { fastDrawingModel } from "../../lib/avatarDrawing";
import { useProviders } from "../../lib/kinbot/providers";
import { pickable } from "../../lib/kinbot/providersModel";
import type { ModelSelection, Settings } from "../../lib/types";
import { changeSettings, defaultModel, saveFallbackModel, saveSettings, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { ModelPicker } from "../ModelPicker";
import { UsagePanel } from "../UsagePanel";
import { Pill } from "../ui";
import { AccessPerBot, AccessSection, LevelCards } from "./AccessLevel";
import { ApprovalRulesPerBot } from "./ApprovalRulesList";
import { RuleRows } from "./SettingsRules";
import { Group, Panel } from "./SettingsKit";
import { Select } from "../SettingsParts";
import { HelperBotsSetting } from "./HelperBotsSetting";
import { IsolationSetting } from "./IsolationSetting";
import { ProvidersList } from "./ProvidersList";
import { FieldStatus, Setting, SettingBlock, SettingsCard, SwitchSetting, Target } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

const EMPTY_RULES = { alwaysAsk: [] as string[], allowWithoutAsking: [] as string[] };

function Rules({
  id,
  title,
  hint,
  example,
  rule,
  phone,
}: {
  id: string;
  title: string;
  hint: string;
  example: string;
  rule: "alwaysAsk" | "allowWithoutAsking";
  phone?: boolean;
}) {
  const rules = useApp((state) => (state.settings?.rules ?? EMPTY_RULES)[rule]);
  return (
    <RuleRows
      id={id}
      title={title}
      hint={hint}
      example={example}
      rules={rules}
      phone={phone}
      save={(next) => changeSettings((settings) => ({ rules: { ...(settings?.rules ?? EMPTY_RULES), [rule]: next } }))}
    />
  );
}

/** "Default for new bots: [Auto-review]": the global default, on the right of the "Access per bot" heading. */
function DefaultApproval({ settings, wide }: { settings: Settings; wide?: boolean }) {
  const field = useFieldSave();
  const saved = globalRuntimeMode(settings) === "full-access" ? "full" : "auto";
  const [picked, setPicked] = useState<"auto" | "full" | null>(null);
  return (
    <div
      data-setting="permissions.default"
      className={wide ? "flex w-full items-center gap-2" : "flex items-center gap-2"}
    >
      <span className="sr-only">Approvals</span>
      <FieldStatus field={field} />
      <span className={wide ? "flex-1 text-[14px]" : "text-[12.5px] text-text-subtle"}>Default for new bots:</span>
      <Select
        label="Approvals"
        value={picked ?? saved}
        options={[
          ["auto", "Auto-review"],
          ["full", "Full access"],
        ]}
        onChange={(next) => {
          setPicked(next);
          void field.run(() => saveSettings({ autoReview: next === "auto" })).then((ok) => ok && setPicked(null));
        }}
      />
    </div>
  );
}

/** The phone's list: a bot and its level, then one tap to choose another level for it. */
function PermissionsPhoneList({ settings }: { settings: Settings }) {
  const bots = useApp((state) => state.bots);
  const [slug, setSlug] = useState<string | null>(null);
  const shown = Object.values(bots).filter((bot) => !bot.hidden);
  const globalMode = globalRuntimeMode(settings);
  const picked = slug ? bots[slug] : undefined;
  if (picked)
    return (
      <div className="kin-swap">
        <button
          type="button"
          onClick={() => setSlug(null)}
          className="mb-3 -ml-1 flex h-11 items-center gap-1 px-1 text-[15px] text-bot-text"
        >
          <ChevronLeftIcon size={18} aria-hidden="true" /> Permissions
        </button>
        <div className="mb-4 flex items-center gap-3">
          <Avatar shape={picked.shape} color={picked.color} picture={picked.avatarImage} size={40} />
          <h2 className="font-display text-[22px] leading-7 font-semibold">{picked.name}</h2>
        </div>
        <AccessSection bot={picked} />
      </div>
    );
  return (
    <Target id="permissions.per-bot">
      <Group className="mb-6">
        <Panel>
          {shown.map((bot) => {
            const level = effectiveAccessLevel(parseAccessLevel(bot.accessLevel) ?? null, globalMode);
            return (
              <button
                key={bot.slug}
                type="button"
                data-bot={bot.slug}
                onClick={() => setSlug(bot.slug)}
                className="flex min-h-[58px] w-full items-center gap-3 border-b border-line px-4 text-left last:border-b-0 hover:bg-hover"
              >
                <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} />
                <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{bot.name}</span>
                <span
                  className={
                    level === "full-access" ? "text-[13.5px] text-warn-text" : "text-[13.5px] text-text-subtle"
                  }
                >
                  {ACCESS_LABEL[level]}
                </span>
                <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle" />
              </button>
            );
          })}
        </Panel>
        <div className="mt-3">
          <Panel>
            <div className="flex min-h-[54px] items-center gap-3 px-4 py-2">
              <DefaultApproval settings={settings} wide />
            </div>
          </Panel>
        </div>
      </Group>
    </Target>
  );
}

export function PermissionsSection({ settings, narrow }: { settings: Settings; narrow?: boolean }) {
  return (
    <>
      {narrow ? (
        <PermissionsPhoneList settings={settings} />
      ) : (
        <>
          <Target id="permissions.per-bot">
            <AccessPerBot action={<DefaultApproval settings={settings} />} />
          </Target>
          <LevelCards />
        </>
      )}
      <ApprovalRulesPerBot />
      <Rules
        id="permissions.always-ask"
        title="Always ask"
        hint="Bots are told to stop and ask when an action matches, even with full access."
        example="Deleting files outside ~/bots"
        rule="alwaysAsk"
        phone={narrow}
      />
      <Rules
        id="permissions.allow"
        title="Allow without asking"
        hint="Bots are told they can go on without asking when an action matches."
        example="Reading my calendar"
        rule="allowWithoutAsking"
        phone={narrow}
      />
      <SettingsCard>
        <SwitchSetting
          id="permissions.chat-permissions"
          label="Chats can give permissions"
          checked={settings.chatPermissions !== false}
          save={(chatPermissions) => saveSettings({ chatPermissions })}
        />
        <HelperBotsSetting />
        <IsolationSetting />
      </SettingsCard>
      <p className="permissions-boundary">
        Kinbot enforces the Always allow and Never allow rules above: it answers T3's approval requests with them. The
        lists below are instructions in each bot's prompt: a bot follows them, and nothing stops one that doesn't.
      </p>
    </>
  );
}

/** The default, backup and avatar models. Each is its own write, so each shows its own state. */
function ModelSetting({
  id,
  value,
  save,
  clear,
}: {
  id: string;
  value: ModelSelection | null;
  save: (selection: ModelSelection | null) => Promise<unknown>;
  clear?: string;
}) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<{ value: ModelSelection | null } | null>(null);
  const shown = picked ? picked.value : value;
  const choose = (selection: ModelSelection | null) => {
    setPicked({ value: selection });
    void field.run(() => save(selection)).then((ok) => ok && setPicked(null));
  };
  return (
    <Setting id={id} field={field}>
      <div className="backup-model-actions flex items-center gap-2">
        <ModelPicker value={shown} onChange={(selection) => choose(selection)} />
        {clear && value && (
          <Pill variant="ghost" onClick={() => choose(null)}>
            {clear}
          </Pill>
        )}
      </div>
    </Setting>
  );
}

export function ModelsSection({ settings }: { settings: Settings }) {
  const fallback = useApp((state) => state.fallbackModel);
  const providers = useApp((state) => state.providers);
  const states = useProviders((state) => state.list);
  const automatic = fastDrawingModel(pickable(providers, states));
  const chosen = settings.avatarDrawingModel ?? null;
  return (
    <>
      <SettingsCard title="Defaults">
        <ModelSetting
          id="models.default"
          value={settings.defaultModel ?? defaultModel()}
          save={(selection) => saveSettings({ defaultModel: selection })}
        />
        <ModelSetting id="models.backup" value={fallback} save={saveFallbackModel} clear="Turn off" />
        <ModelSetting
          id="models.avatar"
          value={chosen ?? automatic}
          save={(selection) => saveSettings({ avatarDrawingModel: selection })}
          clear="Automatic"
        />
        <p className="px-4 pb-3 text-[12.5px] text-text-subtle">
          {chosen
            ? "Automatic picks a fast model for avatars instead."
            : automatic
              ? "Avatars use a fast model that T3 offers: GPT-6 Luna (Fast), else Claude Haiku."
              : "No fast model is available, so each Bot draws its avatars with its own model."}
        </p>
      </SettingsCard>
      <SettingBlock id="models.providers">
        <SettingsCard>
          <ProvidersList />
        </SettingsCard>
      </SettingBlock>
      <SettingBlock id="models.usage">
        <UsagePanel />
      </SettingBlock>
    </>
  );
}
