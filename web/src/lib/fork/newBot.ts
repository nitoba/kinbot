// fork: "New bot in 2 steps" (delivery 8, "07 · Modal · New bot"): the form's data shape and its rules, so the
// dialog only draws them. Step 1 is the face and the name; step 2 is the role, the model, the access level and
// optional instructions. Everything here maps to something bot creation really takes: `label` is the bot's job
// (it reaches the bot as "Your job: …"), `instructions` its standing instructions, `model` its T3 model and
// `access` the per-bot level the gateway keeps (PUT /api/bots/:slug/access, set right after the bot exists).
import { t } from "../i18n.ts";
import type { AccessLevel } from "../../../../shared/access-level.mts";
import type { AvatarMaterialName } from "../../../../shared/avatar-material.mts";
import avatarConfig from "../../../../shared/avatar-config.json" with { type: "json" };
import { BOT_INSTRUCTIONS_MAX, composeBotInstructions } from "../botInstructions.ts";
import type { PortableBotBundle } from "../botTemplates.ts";
import type { Bot, Machine, ModelSelection } from "../types.ts";

const SHAPE_NAMES: string[] = avatarConfig.shapes;
const PICKER_COLORS: { id: string; name: string; value: string }[] = avatarConfig.pickerColors;

export const NAME_MAX = 40;
export const ROLE_MAX = 60;
export { BOT_INSTRUCTIONS_MAX };

/** The five shapes the form shows, then "+N" for the rest of the engine's shapes. */
export const SHAPES_SHOWN = ["ball", "squircle", "hex", "drop", "tablet"] as const;
export const SHAPES_MORE = SHAPE_NAMES.filter((shape) => !(SHAPES_SHOWN as readonly string[]).includes(shape));
/** The palette without black (it turns white in dark mode); a colour of one's own is in "Draw a custom face". */
const SWATCH_ORDER = ["green", "cyan", "blue", "violet", "magenta", "red", "orange", "yellow", "brown", "gray"];
export const SWATCHES = SWATCH_ORDER.flatMap((id) => PICKER_COLORS.filter((color) => color.id === id));

/** The three faces under the big one: what the bot looks like at work, when it asks, and when it rests. */
export const MOODS = [
  { id: "work", state: "working" },
  { id: "asks", state: "waiting" },
  { id: "rests", state: "sleeping" },
] as const;

export type Role = { id: string; label: string; example: string };
export const CUSTOM_ROLE = "custom";
/** A role is the bot's one-line job; its example is what the instructions field suggests for it. */
export const ROLES: Role[] = [
  {
    id: "home",
    get label() {
      return t("newbot.role.home.label");
    },
    get example() {
      return t("newbot.role.home.example");
    },
  },
  {
    id: "assistant",
    get label() {
      return t("newbot.role.assistant.label");
    },
    get example() {
      return t("newbot.role.assistant.example");
    },
  },
  {
    id: "code",
    get label() {
      return t("newbot.role.code.label");
    },
    get example() {
      return t("newbot.role.code.example");
    },
  },
  {
    id: "research",
    get label() {
      return t("newbot.role.research.label");
    },
    get example() {
      return t("newbot.role.research.example");
    },
  },
  {
    id: "money",
    get label() {
      return t("newbot.role.money.label");
    },
    get example() {
      return t("newbot.role.money.example");
    },
  },
];

/** A face as the avatar editor holds it (the same shape as its `AvatarDraft`). */
export type AvatarDraft = {
  shape: string;
  color: string;
  material?: AvatarMaterialName;
  avatarImage?: string | null;
  avatarDefinition?: unknown;
};

export type NewBotDraft = {
  name: string;
  avatar: AvatarDraft;
  /** A `ROLES` id, `CUSTOM_ROLE` or null. */
  role: string | null;
  customRole: string;
  model: ModelSelection | null;
  access: AccessLevel;
  /** The person confirmed "Give <name> full access?" for this draft. */
  fullAccessConfirmed: boolean;
  instructions: string;
  /** The machine the bot is made on: another machine's environment id, or null for this one. */
  environmentId: string | null;
};

/** The other machines a bot can be made on: online and paired directly (a session there, not only T3's link). */
export const newBotHosts = (machines: readonly Machine[] | null | undefined): Machine[] =>
  (machines ?? []).filter((machine) => !machine.local && machine.route === "direct" && machine.status === "online");

/** The machine the draft names, if it can still host: one that went offline or was unpaired since falls back to this one. */
export const chosenHost = (draft: Pick<NewBotDraft, "environmentId">, hosts: readonly Machine[]): Machine | null =>
  hosts.find((machine) => machine.environmentId === draft.environmentId) ?? null;

/** A friendly start: a squircle in the palette's teal, the model Settings picks and Auto-review. */
export function initialDraft(model: ModelSelection | null): NewBotDraft {
  return {
    name: "",
    avatar: { shape: "squircle", color: "cyan", material: "flat", avatarImage: null, avatarDefinition: null },
    role: null,
    customRole: "",
    model,
    access: "auto-review",
    fullAccessConfirmed: false,
    instructions: "",
    environmentId: null,
  };
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Why the name can't be used, or "". An empty name only counts once `attempted`; the rest is said as it's typed. */
export function nameError(name: string, bots: Record<string, Pick<Bot, "name">>, attempted: boolean) {
  const trimmed = name.trim();
  if (!trimmed) return attempted ? t("newbot.nameEmpty") : "";
  if (trimmed.length > NAME_MAX) return t("newbot.nameLong", { max: NAME_MAX });
  const taken = Object.values(bots).find((bot) => fold(bot.name) === fold(trimmed));
  return taken ? t("newbot.nameTaken", { name: taken.name }) : "";
}

/** What the bot is told its job is: a role's name, or what the person typed for "Custom…". */
export function roleLabel(draft: Pick<NewBotDraft, "role" | "customRole">) {
  if (draft.role === CUSTOM_ROLE) return draft.customRole.trim();
  return ROLES.find((role) => role.id === draft.role)?.label ?? "";
}

/** The instructions field's grey example: the picked role's, else a general one. */
export function instructionsExample(draft: Pick<NewBotDraft, "role">) {
  const example = ROLES.find((role) => role.id === draft.role)?.example;
  return example ? t("newbot.example", { example }) : t("newbot.genericExample");
}

export const instructionsTooLong = (draft: Pick<NewBotDraft, "instructions">) =>
  draft.instructions.length > BOT_INSTRUCTIONS_MAX;

/** Whether the person typed or picked anything: Esc and Cancel ask before throwing it away. */
export function isDirty(draft: NewBotDraft, initial: NewBotDraft) {
  return (
    draft.name.trim() !== "" ||
    draft.role !== null ||
    draft.instructions.trim() !== "" ||
    draft.access !== initial.access ||
    draft.environmentId !== initial.environmentId ||
    draft.avatar.shape !== initial.avatar.shape ||
    draft.avatar.color !== initial.avatar.color ||
    !!draft.avatar.avatarImage ||
    !!draft.avatar.avatarDefinition ||
    draft.model?.instanceId !== initial.model?.instanceId ||
    draft.model?.model !== initial.model?.model
  );
}

/** What `createBot` takes. The access level isn't part of it: the gateway sets it once the bot exists. */
export function createInput(draft: NewBotDraft, first: boolean) {
  return {
    name: draft.name.trim(),
    label: roleLabel(draft),
    instructions: draft.instructions.trim(),
    ...draft.avatar,
    model: draft.model,
    section: null,
    primary: first,
    ...(draft.environmentId ? { environmentId: draft.environmentId } : {}),
  };
}

/** A shape the face row can show as chosen: one of the engine's shapes (a picture or an object isn't). */
export const isPlainShape = (avatar: AvatarDraft) =>
  !avatar.avatarImage && !avatar.avatarDefinition && SHAPE_NAMES.includes(avatar.shape);

/** A Bot file (`.kinbot.json`) fills the form: name, face, job and instructions. */
export function applyBundle(draft: NewBotDraft, bundle: PortableBotBundle): NewBotDraft {
  const label = bundle.label.trim();
  const instructions =
    bundle.instructions ?? composeBotInstructions({ does: bundle.does, doesNot: bundle.doesNot, style: bundle.style });
  return {
    ...draft,
    name: bundle.name,
    avatar: { shape: bundle.shape, color: bundle.color, material: "flat", avatarImage: null, avatarDefinition: null },
    role: label ? CUSTOM_ROLE : null,
    customRole: label.slice(0, ROLE_MAX),
    instructions,
  };
}
