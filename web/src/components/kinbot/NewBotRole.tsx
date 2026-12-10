// "New bot" step 2, the role, the model, the access level and the optional instructions
// ("07 · Modal · New bot · 2 Role and model"). The role is the bot's one-line job, the model is Kinbot's own
// picker, the access level is Kinbot's per-bot level (set once the bot exists) and the instructions its
// standing instructions.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import {
  BookOpenIcon,
  CheckIcon,
  CodeIcon,
  HomeIcon,
  LaptopIcon,
  MonitorIcon,
  PencilIcon,
  ServerIcon,
  WalletIcon,
  type IconComponent,
} from "../../icons";
import { useRef, type KeyboardEvent } from "react";
import { ACCESS_LEVELS, type AccessLevel } from "../../../../shared/access-level.mts";
import { accessDescription, accessLabel } from "../../lib/kinbot/accessWords";
import { ModelPicker } from "../ModelPicker";
import { ProviderNeeds } from "./ProviderNeeds";
import {
  BOT_INSTRUCTIONS_MAX,
  CUSTOM_ROLE,
  ROLES,
  ROLE_MAX,
  instructionsExample,
  instructionsTooLong,
  roleLabel,
  type NewBotDraft,
} from "../../lib/kinbot/newBot";
import type { Machine, ModelSelection } from "../../lib/types";
import { PreviewCard } from "./NewBotFace";

export function RolePreview({ draft, host = null }: { draft: NewBotDraft; host?: Machine | null }) {
  const label = roleLabel(draft);
  return (
    <PreviewCard draft={draft}>
      {label ? (
        <span className="max-w-full truncate rounded-full bg-card px-2.5 py-1 text-[12px] text-bot-text">{label}</span>
      ) : (
        <span className="text-[12px] text-faint">{t("onboarding.bot.noRole")}</span>
      )}
      {host && (
        // Keyed by the machine, so the chip pops in again when another one is picked.
        <span
          key={host.environmentId}
          data-host-chip
          className="pop-in flex max-w-full items-center gap-1.5 truncate rounded-full bg-card px-2.5 py-1 text-[12px] text-muted"
        >
          {host.laptop ? <LaptopIcon size={12} aria-hidden="true" /> : <ServerIcon size={12} aria-hidden="true" />}
          {t("newbot.on", { host: host.label })}
        </span>
      )}
    </PreviewCard>
  );
}

const field = "flex flex-col gap-2";

/** The icon each role tile carries on the board ("07 · Modal · New bot · 2"). */
export const ROLE_ICON: Record<string, IconComponent> = {
  home: HomeIcon,
  assistant: BookOpenIcon,
  code: CodeIcon,
  research: BookOpenIcon,
  money: WalletIcon,
  [CUSTOM_ROLE]: PencilIcon,
};

/** The three (or six) things a bot needs to start. Enter creates it, from any of the choices. */
export function RoleStep({
  draft,
  setDraft,
  onAccess,
  disabled,
  hosts = [],
}: {
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  /** A choice of access level: Full access is confirmed before it is taken. */
  onAccess: (level: AccessLevel) => void;
  disabled: boolean;
  /** The other machines the bot can be made on; with none the machine isn't asked. */
  hosts?: readonly Machine[];
}) {
  const tooLong = instructionsTooLong(draft);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <RoleChips draft={draft} setDraft={setDraft} disabled={disabled} />
      <div className={field}>
        <div className="text-[12.5px] text-muted">{t("newbot.model")}</div>
        {/* A button that opens the picker keeps Enter for itself, so the wrapper marks it. */}
        <div data-action>
          <ModelPicker
            value={draft.model}
            onChange={(model: ModelSelection) => setDraft({ model })}
            title={t("onboarding.bot.modelTitle")}
            triggerClassName="model-trigger flex h-10 w-full items-center gap-2 rounded-xl border border-line bg-card px-3 text-left text-[14px] hover:bg-hover"
          />
        </div>
        {!draft.model && <ProviderNeeds />}
      </div>
      {hosts.length > 0 && (
        <HostField
          hosts={hosts}
          value={draft.environmentId}
          onChange={(environmentId) => setDraft({ environmentId })}
          disabled={disabled}
        />
      )}
      <div className={field}>
        <div className="text-[12.5px] text-muted" id="kin-new-bot-access">
          {t("newbot.access")}
        </div>
        <div
          role="radiogroup"
          aria-labelledby="kin-new-bot-access"
          className="grid grid-cols-3 gap-0.5 rounded-xl bg-card p-0.5"
        >
          {ACCESS_LEVELS.map((level) => (
            <button
              key={level}
              type="button"
              role="radio"
              aria-checked={draft.access === level}
              disabled={disabled}
              onClick={() => onAccess(level)}
              className={clsx(
                "min-h-9 rounded-[10px] px-2 text-[12.5px]",
                draft.access === level ? "bg-active text-fg" : "text-muted hover:bg-hover",
              )}
            >
              {accessLabel(level)}
            </button>
          ))}
        </div>
        <p className="text-[12px] text-muted">{accessDescription(draft.access)}</p>
      </div>
      <div className={field}>
        <label
          htmlFor="kin-new-bot-instructions"
          className="flex items-baseline justify-between text-[12.5px] text-muted"
        >
          {t("newbot.instructions")} <span className="text-[11.5px] text-faint">{t("newbot.optional")}</span>
        </label>
        <textarea
          id="kin-new-bot-instructions"
          rows={3}
          value={draft.instructions}
          disabled={disabled}
          placeholder={instructionsExample(draft)}
          onChange={(event) => setDraft({ instructions: event.target.value })}
          aria-invalid={tooLong ? true : undefined}
          className="w-full resize-none rounded-xl border border-line bg-card px-3 py-2 text-[13px] outline-none placeholder:text-faint focus:border-bot aria-invalid:border-danger"
        />
        {draft.instructions.length > BOT_INSTRUCTIONS_MAX * 0.9 && (
          <p
            role={tooLong ? "alert" : undefined}
            className={clsx("text-right text-[11.5px]", tooLong ? "text-danger" : "text-muted")}
          >
            {draft.instructions.length.toLocaleString()} / {BOT_INSTRUCTIONS_MAX.toLocaleString()}
          </p>
        )}
      </div>
    </div>
  );
}

/** Where a tile's machine lives: a laptop, another computer or a server that is always on. */
const hostIcon = (machine: Machine | null): IconComponent =>
  !machine ? MonitorIcon : machine.laptop ? LaptopIcon : ServerIcon;

/**
 * "Runs on": this machine or one of the other machines that can host a bot (upstream's host picker, drawn as the role chips
 * are). One choice, so it is a radio group with arrow keys; the picked tile carries a check that pops in. The machines are
 * ones that are online and paired directly, so what is offered can be made right now.
 */
export function HostField({
  hosts,
  value,
  onChange,
  disabled,
}: {
  hosts: readonly Machine[];
  /** The machine's environment id, or null for this one. */
  value: string | null;
  onChange: (environmentId: string | null) => void;
  disabled: boolean;
}) {
  const choices: { id: string | null; label: string; machine: Machine | null }[] = [
    { id: null, label: t("newbot.thisMachine"), machine: null },
    ...hosts.map((machine) => ({ id: machine.environmentId, label: machine.label, machine })),
  ];
  const group = useRef<HTMLDivElement>(null);
  // Arrow keys move the choice and the focus together, as a radio group does.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step || disabled) return;
    event.preventDefault();
    const at = Math.max(
      0,
      choices.findIndex((choice) => choice.id === value),
    );
    const next = choices[(at + step + choices.length) % choices.length];
    onChange(next.id);
    group.current?.querySelector<HTMLElement>(`[data-host="${next.id ?? ""}"]`)?.focus();
  };
  return (
    <div className={field} data-host-field>
      <div className="text-[12.5px] text-muted" id="kin-new-bot-host">
        {t("newbot.runsOn")}
      </div>
      <div
        ref={group}
        role="radiogroup"
        aria-labelledby="kin-new-bot-host"
        onKeyDown={onKeyDown}
        className="grid grid-cols-2 gap-2 max-md:grid-cols-1"
      >
        {choices.map((choice) => {
          const on = (value ?? null) === choice.id;
          const Icon = hostIcon(choice.machine);
          return (
            <button
              key={choice.id ?? "here"}
              type="button"
              role="radio"
              aria-checked={on}
              data-host={choice.id ?? ""}
              tabIndex={on ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(choice.id)}
              className={clsx(
                "flex min-h-10 items-center gap-2 rounded-xl border px-3 text-left text-[13px] max-md:min-h-11",
                on ? "border-bot-ring bg-bot-bg text-fg" : "border-line bg-card text-muted hover:bg-hover",
              )}
            >
              <Icon size={14} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {on && <CheckIcon size={14} aria-hidden="true" className="pop-in shrink-0 text-bot-text" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The role chips ("Personal assistant", "Research", …) and the field for a custom one: the dialog's step 2 and the onboarding's first bot. */
export function RoleChips({
  draft,
  setDraft,
  disabled,
  label = t("newbot.role"),
}: {
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  disabled: boolean;
  label?: string;
}) {
  const choices = [
    ...ROLES.map((role) => ({ id: role.id, label: role.label })),
    { id: CUSTOM_ROLE, label: t("newbot.custom") },
  ];
  // The role chip the focus lands on when the step opens: the picked one, else the first.
  const firstId = draft.role ?? choices[0].id;
  return (
    <div className={field}>
      <div className="text-[12.5px] text-muted" id="kin-new-bot-role">
        {label}
      </div>
      <div role="group" aria-labelledby="kin-new-bot-role" className="grid grid-cols-2 gap-2" data-roles>
        {choices.map((choice) => {
          const Icon = ROLE_ICON[choice.id];
          return (
            <button
              key={choice.id}
              type="button"
              disabled={disabled}
              data-role={choice.id}
              data-first={choice.id === firstId ? "" : undefined}
              aria-pressed={draft.role === choice.id}
              onClick={() => setDraft({ role: draft.role === choice.id ? null : choice.id })}
              className={clsx(
                "flex min-h-10 items-center gap-2 rounded-xl border px-3 text-left text-[13px]",
                draft.role === choice.id
                  ? "border-bot-ring bg-bot-bg text-fg"
                  : "border-line bg-card text-muted hover:bg-hover",
              )}
            >
              {Icon && <Icon size={14} aria-hidden="true" className="shrink-0" />}
              {choice.label}
            </button>
          );
        })}
      </div>
      {draft.role === CUSTOM_ROLE && (
        <input
          aria-label={t("newbot.itsJob")}
          autoFocus
          value={draft.customRole}
          maxLength={ROLE_MAX}
          disabled={disabled}
          placeholder={t("newbot.jobPlaceholder")}
          onChange={(event) => setDraft({ customRole: event.target.value })}
          className="h-10 w-full rounded-xl border border-line bg-card px-3 text-[13px] outline-none placeholder:text-faint focus:border-bot"
        />
      )}
    </div>
  );
}
