// fork: "New bot" step 2, the role, the model, the access level and the optional instructions
// ("07 · Modal · New bot · 2 Role and model"). The role is the bot's one-line job, the model is Threebot's own
// picker, the access level is the fork's per-bot level (set once the bot exists) and the instructions its
// standing instructions.
import { clsx } from "clsx";
import { BookOpen, Code, House, NotebookText, Pencil, Wallet, type LucideIcon } from "lucide-react";
import { ACCESS_DESCRIPTION, ACCESS_LABEL, ACCESS_LEVELS, type AccessLevel } from "../../../../shared/access-level.mts";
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
} from "../../lib/fork/newBot";
import type { ModelSelection } from "../../lib/types";
import { PreviewCard } from "./NewBotFace";

export function RolePreview({ draft }: { draft: NewBotDraft }) {
  const label = roleLabel(draft);
  return (
    <PreviewCard draft={draft}>
      {label ? (
        <span className="max-w-full truncate rounded-full bg-card px-2.5 py-1 text-[12px] text-bot-text">{label}</span>
      ) : (
        <span className="text-[12px] text-faint">No role yet</span>
      )}
    </PreviewCard>
  );
}

const field = "flex flex-col gap-2";

/** The icon each role tile carries on the board ("07 · Modal · New bot · 2"). */
export const ROLE_ICON: Record<string, LucideIcon> = {
  home: House,
  assistant: NotebookText,
  code: Code,
  research: BookOpen,
  money: Wallet,
  [CUSTOM_ROLE]: Pencil,
};

/** The three (or six) things a bot needs to start. Enter creates it, from any of the choices. */
export function RoleStep({
  draft,
  setDraft,
  onAccess,
  disabled,
}: {
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  /** A choice of access level: Full access is confirmed before it is taken. */
  onAccess: (level: AccessLevel) => void;
  disabled: boolean;
}) {
  const tooLong = instructionsTooLong(draft);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <RoleChips draft={draft} setDraft={setDraft} disabled={disabled} />
      <div className={field}>
        <div className="text-[12.5px] text-muted">Model</div>
        {/* A button that opens the picker keeps Enter for itself, so the wrapper marks it. */}
        <div data-action>
          <ModelPicker
            value={draft.model}
            onChange={(model: ModelSelection) => setDraft({ model })}
            title="Model for this bot"
            triggerClassName="model-trigger flex h-10 w-full items-center gap-2 rounded-xl border border-line bg-card px-3 text-left text-[14px] hover:bg-hover"
          />
        </div>
        {!draft.model && <ProviderNeeds />}
      </div>
      <div className={field}>
        <div className="text-[12.5px] text-muted" id="kin-new-bot-access">
          Access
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
              {ACCESS_LABEL[level]}
            </button>
          ))}
        </div>
        <p className="text-[12px] text-muted">{ACCESS_DESCRIPTION[draft.access]}</p>
      </div>
      <div className={field}>
        <label
          htmlFor="kin-new-bot-instructions"
          className="flex items-baseline justify-between text-[12.5px] text-muted"
        >
          Instructions <span className="text-[11.5px] text-faint">Optional</span>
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

/** The role chips ("Personal assistant", "Research", …) and the field for a custom one: the dialog's step 2 and the onboarding's first bot. */
export function RoleChips({
  draft,
  setDraft,
  disabled,
  label = "Role",
}: {
  draft: NewBotDraft;
  setDraft: (patch: Partial<NewBotDraft>) => void;
  disabled: boolean;
  label?: string;
}) {
  const choices = [...ROLES.map((role) => ({ id: role.id, label: role.label })), { id: CUSTOM_ROLE, label: "Custom…" }];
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
          aria-label="Its job"
          autoFocus
          value={draft.customRole}
          maxLength={ROLE_MAX}
          disabled={disabled}
          placeholder="A few words on its job, e.g. Garden and plants"
          onChange={(event) => setDraft({ customRole: event.target.value })}
          className="h-10 w-full rounded-xl border border-line bg-card px-3 text-[13px] outline-none placeholder:text-faint focus:border-bot"
        />
      )}
    </div>
  );
}
