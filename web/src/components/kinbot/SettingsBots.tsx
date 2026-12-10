// The "Bots" group of the Settings page: Permissions and Models (Bots is SettingsBotsPage), as boards "34 · Settings" draw
// them. The Kinbot parts that stand alone (the access level per bot, the rules, the model picker, the plan usage) are reused.
import { useState } from "react";
import { effectiveAccessLevel, globalRuntimeMode, parseAccessLevel } from "../../../../shared/access-level.mts";
import { CheckCheckIcon, ChevronLeftIcon, ChevronRightIcon, HandIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { needsConfirmation, setDefaultAccess } from "../../lib/kinbot/accessActions";
import { accessLabel } from "../../lib/kinbot/accessWords";
import { fastDrawingModel } from "../../lib/avatarDrawing";
import { useProviders } from "../../lib/kinbot/providers";
import { pickable } from "../../lib/kinbot/providersModel";
import type { ModelSelection, Settings } from "../../lib/types";
import { changeSettings, defaultModel, saveFallbackModel, saveSettings, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { ModelPicker } from "../ModelPicker";
import { UsagePanel } from "../UsagePanel";
import { Pill } from "../ui";
import { AccessPerBot, AccessSection, DefaultFullAccessConfirm, LevelCards } from "./AccessLevel";
import { ApprovalRulesPerBot } from "./ApprovalRulesList";
import { RuleRows } from "./SettingsRules";
import { Group, Panel } from "./SettingsKit";
import { ProviderCards } from "./ProviderCards";
import { Select } from "../SettingsParts";
import { HelperBotsSetting } from "./HelperBotsSetting";
import { IsolationSetting } from "./IsolationSetting";
import { entryOf, FieldStatus, Setting, SettingBlock, SettingsCard, SwitchSetting, Target } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

const EMPTY_RULES = { alwaysAsk: [] as string[], allowWithoutAsking: [] as string[] };

function Rules({
  rule,
  phone,
  ...card
}: {
  id: string;
  title: string;
  hint: string;
  example: string;
  icon: React.ReactNode;
  tone: "warn" | "ok";
  rule: "alwaysAsk" | "allowWithoutAsking";
  phone?: boolean;
}) {
  const rules = useApp((state) => (state.settings?.rules ?? EMPTY_RULES)[rule]);
  return (
    <RuleRows
      {...card}
      rules={rules}
      phone={phone}
      save={(next) => changeSettings((settings) => ({ rules: { ...(settings?.rules ?? EMPTY_RULES), [rule]: next } }))}
    />
  );
}

/**
 * The global default, on the right of the "Access per bot" heading: new bots and every bot with no level of its own.
 * Full access asks first, naming those bots (#224); lowering it never asks.
 */
function DefaultApproval({ settings, wide }: { settings: Settings; wide?: boolean }) {
  const field = useFieldSave();
  const saved = globalRuntimeMode(settings) === "full-access" ? "full" : "auto";
  // What is being saved. Once it is saved, or isn't, the control says what the default really is.
  const [picked, setPicked] = useState<{ value: "auto" | "full" } | null>(null);
  const shown = picked?.value ?? saved;
  const [confirming, setConfirming] = useState(false);
  const save = (next: "auto" | "full", confirmed?: string[]) => {
    const mine = { value: next };
    setPicked(mine);
    void field
      .run(() =>
        setDefaultAccess(next === "full" ? "full-access" : "auto-review", confirmed).catch((error) => {
          if (!needsConfirmation(error)) throw error;
          // This page was out of date (the default, or the bots it reaches): ask, instead of a Try again that can't work.
          setConfirming(true);
          throw new Error(t("access.confirm.default.needed"));
        }),
      )
      .then(() => setPicked((current) => (current === mine ? null : current)));
  };
  return (
    <div
      data-setting="permissions.default"
      className={wide ? "flex w-full items-center gap-2" : "flex items-center gap-2"}
    >
      <span className="sr-only">{entryOf("permissions.default").label}</span>
      <FieldStatus field={field} />
      <span className={wide ? "flex-1 text-[14px]" : "text-[12.5px] text-text-subtle"}>
        {t("access.default.forNew")}
      </span>
      <Select
        label={entryOf("permissions.default").label}
        value={shown}
        options={[
          ["auto", accessLabel("auto-review")],
          ["full", accessLabel("full-access")],
        ]}
        onChange={(next) => {
          if (next === "full" && shown !== "full") setConfirming(true);
          else save(next);
        }}
      />
      {confirming && (
        <DefaultFullAccessConfirm
          onClose={() => setConfirming(false)}
          onConfirm={(bots) => {
            setConfirming(false);
            save("full", bots);
          }}
        />
      )}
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
          <ChevronLeftIcon size={18} aria-hidden="true" /> {t("settings.nav.permissions")}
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
                  {accessLabel(level)}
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
  const byDefault = effectiveAccessLevel(null, globalRuntimeMode(settings));
  return (
    <>
      {narrow ? (
        <>
          <PermissionsPhoneList settings={settings} />
          <LevelCards current={byDefault} />
        </>
      ) : (
        <>
          <LevelCards current={byDefault} />
          <Target id="permissions.per-bot">
            <AccessPerBot action={<DefaultApproval settings={settings} />} />
          </Target>
        </>
      )}
      <section aria-labelledby="kin-your-rules" className="kin-your-rules mb-8">
        <div className="mb-2.5 pl-0.5">
          <h3 id="kin-your-rules" className="text-[15.5px] leading-6 font-semibold">
            {t("rules.yours")}
          </h3>
          <p className="text-[12.5px] text-text-subtle">{t("rules.yours.hint")}</p>
        </div>
        <div className="grid grid-cols-2 items-start gap-3 max-lg:grid-cols-1">
          <Rules
            id="permissions.always-ask"
            title={entryOf("permissions.always-ask").label}
            hint={entryOf("permissions.always-ask").helper}
            example={t("rules.example.ask")}
            icon={<HandIcon size={18} aria-hidden="true" />}
            tone="warn"
            rule="alwaysAsk"
            phone={narrow}
          />
          <Rules
            id="permissions.allow"
            title={entryOf("permissions.allow").label}
            hint={entryOf("permissions.allow").helper}
            example={t("rules.example.allow")}
            icon={<CheckCheckIcon size={18} aria-hidden="true" />}
            tone="ok"
            rule="allowWithoutAsking"
            phone={narrow}
          />
        </div>
      </section>
      <ApprovalRulesPerBot />
      <p className="permissions-boundary mb-7">{t("rules.boundary")}</p>
      <SettingsCard>
        <SwitchSetting
          id="permissions.chat-permissions"
          label={entryOf("permissions.chat-permissions").label}
          checked={settings.chatPermissions !== false}
          save={(chatPermissions) => saveSettings({ chatPermissions })}
        />
        <HelperBotsSetting />
        <IsolationSetting />
      </SettingsCard>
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
      <SettingBlock id="models.providers" bare>
        <ProviderCards />
      </SettingBlock>
      <SettingsCard title={t("models.use")} hint={t("models.use.hint")}>
        <ModelSetting
          id="models.default"
          value={settings.defaultModel ?? defaultModel()}
          save={(selection) => saveSettings({ defaultModel: selection })}
        />
        <ModelSetting id="models.backup" value={fallback} save={saveFallbackModel} clear={t("models.turnOff")} />
        <ModelSetting
          id="models.avatar"
          value={chosen ?? automatic}
          save={(selection) => saveSettings({ avatarDrawingModel: selection })}
          clear={t("models.automatic")}
        />
        <p className="border-t border-line px-4 py-3 text-[12.5px] text-text-subtle">
          {chosen ? t("models.avatar.chosen") : automatic ? t("models.avatar.fast") : t("models.avatar.none")}
        </p>
      </SettingsCard>
      <SettingBlock id="models.usage">
        <UsagePanel />
      </SettingBlock>
    </>
  );
}
