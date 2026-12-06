// fork: the "Bots" sections of the Settings page: Bots, Permissions and Models. The Threebot parts that stand alone
// (the access level per bot, the rules, the model picker, the plan usage) are reused as they are.
import { FolderGit2, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import { globalRuntimeMode } from "../../../../shared/access-level.mts";
import { fastDrawingModel } from "../../lib/avatarDrawing";
import { botRole } from "../../lib/botRoles";
import { moveBot } from "../../lib/fork/botMapActions";
import { availableSections } from "../../lib/sections";
import type { Bot, ModelSelection, Settings } from "../../lib/types";
import { changeSettings, defaultModel, openDialog, saveFallbackModel, saveSettings, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { ModelPicker } from "../ModelPicker";
import { RuleList } from "../SettingsDialog";
import { SkillsDialog } from "../SkillsDialog";
import { UsagePanel } from "../UsagePanel";
import { Pill } from "../ui";
import { AccessPerBot } from "./AccessLevel";
import { IsolationSetting } from "./IsolationSetting";
import {
  ActionRow,
  FieldStatus,
  Setting,
  SelectSetting,
  SettingBlock,
  SettingsCard,
  SwitchSetting,
} from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

const NO_SECTION = "";

function BotLine({ bot, sections }: { bot: Bot; sections: readonly string[] }) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<string | null>(null);
  const role = botRole(bot);
  const shown = picked ?? bot.section ?? NO_SECTION;
  return (
    <div
      data-bot={bot.slug}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 last:border-b-0"
    >
      <span className="grid size-8 shrink-0 place-items-center overflow-hidden">
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} />
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <div className="flex items-center gap-2 text-[13.5px] font-medium">
          <span className="truncate">{bot.name}</span>
          {role && (
            <span className="shrink-0 rounded-full bg-fill-2 px-2 py-0.5 text-[11.5px] font-normal text-text-subtle">
              {role}
            </span>
          )}
          {bot.adopted && (
            <span className="shrink-0 rounded-full bg-fill-2 px-2 py-0.5 text-[11.5px] font-normal text-text-subtle">
              From a project
            </span>
          )}
        </div>
        <div className="mt-0.5 truncate font-mono text-[12px] text-text-subtle" title={bot.workspaceRoot}>
          {bot.workspaceRoot}
        </div>
        {field.state.kind === "error" && (
          <div className="mt-1.5">
            <FieldStatus field={field} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {field.state.kind !== "error" && <FieldStatus field={field} />}
        <select
          aria-label={`${bot.name}'s section`}
          value={shown}
          className="settings-select"
          onChange={(event) => {
            const next = event.target.value;
            setPicked(next);
            void field.run(() => moveBot(bot.slug, next || null)).then((ok) => ok && setPicked(null));
          }}
        >
          <option value={NO_SECTION}>No section</option>
          {sections.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        {bot.adopted && (
          <Pill variant="soft" onClick={() => openDialog({ kind: "delete-bot", slug: bot.slug })}>
            Turn back into a plain project
          </Pill>
        )}
      </div>
    </div>
  );
}

export function BotsSection() {
  const bots = useApp((state) => state.bots);
  const rooms = useApp((state) => state.rooms);
  const saved = useApp((state) => state.settings?.sections);
  const [skills, setSkills] = useState(false);
  const list = Object.values(bots).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  const sections = availableSections(saved, bots, rooms);
  const groups = [
    ...sections.map((name) => [name, list.filter((bot) => bot.section === name)] as const),
    [NO_SECTION, list.filter((bot) => !bot.section || !sections.includes(bot.section))] as const,
  ].filter(([, members]) => members.length > 0);
  return (
    <>
      <SettingsCard>
        <ActionRow id="bots.new" icon={<Plus size={17} />} onClick={() => openDialog("new-bot")} />
        <ActionRow id="bots.adopt" icon={<FolderGit2 size={17} />} onClick={() => openDialog("adopt-project")} />
        <ActionRow id="bots.skills" icon={<Sparkles size={17} />} onClick={() => setSkills(true)} />
      </SettingsCard>
      <SettingBlock id="bots.list" bare>
        {list.length === 0 && (
          <SettingsCard title="Your Bots">
            <p className="px-4 py-3.5 text-[13.5px] text-text-subtle">No Bots yet</p>
          </SettingsCard>
        )}
        {groups.map(([name, members]) => (
          <SettingsCard key={name || "none"} title={name || (sections.length ? "No section" : "Your Bots")}>
            {members.map((bot) => (
              <BotLine key={bot.slug} bot={bot} sections={sections} />
            ))}
          </SettingsCard>
        ))}
      </SettingBlock>
      {skills && <SkillsDialog onClose={() => setSkills(false)} />}
    </>
  );
}

const EMPTY_RULES = { alwaysAsk: [] as string[], allowWithoutAsking: [] as string[] };

function Rules({
  id,
  title,
  desc,
  rule,
}: {
  id: string;
  title: string;
  desc: string;
  rule: "alwaysAsk" | "allowWithoutAsking";
}) {
  const rules = useApp((state) => (state.settings?.rules ?? EMPTY_RULES)[rule]);
  const field = useFieldSave();
  return (
    <SettingBlock id={id} bare>
      <RuleList
        title={title}
        desc={desc}
        rules={rules}
        onChange={(next) =>
          field.run(() =>
            changeSettings((settings) => ({ rules: { ...(settings?.rules ?? EMPTY_RULES), [rule]: next } })),
          )
        }
      />
      <div className="-mt-4 mb-6 pl-3.5">
        <FieldStatus field={field} />
      </div>
    </SettingBlock>
  );
}

export function PermissionsSection({ settings }: { settings: Settings }) {
  const approvals = globalRuntimeMode(settings) === "full-access" ? "full" : "auto";
  return (
    <>
      <SettingsCard title="Default for new bots">
        <SelectSetting
          id="permissions.default"
          label="Approvals"
          value={approvals}
          options={[
            ["auto", "Auto-review"],
            ["full", "Full access"],
          ]}
          save={(next) => saveSettings({ autoReview: next === "auto" })}
        />
      </SettingsCard>
      <SettingBlock id="permissions.per-bot" bare>
        <AccessPerBot />
      </SettingBlock>
      <Rules
        id="permissions.always-ask"
        title="Always Ask"
        desc="Stop and ask when an action matches these rules"
        rule="alwaysAsk"
      />
      <Rules
        id="permissions.allow"
        title="Allow without Asking"
        desc="Continue automatically when an action matches these rules"
        rule="allowWithoutAsking"
      />
      <SettingsCard>
        <SwitchSetting
          id="permissions.chat-permissions"
          label="Chats can give permissions"
          checked={settings.chatPermissions !== false}
          save={(chatPermissions) => saveSettings({ chatPermissions })}
        />
        <IsolationSetting />
      </SettingsCard>
      <p className="permissions-boundary">
        Rules are instructions for your Bots. Provider approval policies determine which actions require confirmation.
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
  const automatic = fastDrawingModel(providers);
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
          {providers.length === 0 && (
            <p className="px-4 py-3.5 text-[13.5px] text-text-subtle">T3 has not reported any providers yet.</p>
          )}
          {providers.map((provider) => (
            <div
              key={provider.instanceId}
              data-provider={provider.instanceId}
              className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium">{provider.displayName}</div>
                <div className="mt-0.5 text-[12.5px] text-text-subtle">
                  {provider.models.length === 1 ? "1 model" : `${provider.models.length} models`}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-medium ${provider.enabled && provider.status === "ready" ? "bg-success-bg text-success-text" : "bg-fill-2 text-text-subtle"}`}
              >
                {!provider.enabled
                  ? "Off"
                  : provider.status === "ready"
                    ? "Ready"
                    : provider.status.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase())}
              </span>
            </div>
          ))}
        </SettingsCard>
      </SettingBlock>
      <SettingBlock id="models.usage">
        <UsagePanel />
      </SettingBlock>
    </>
  );
}
