// The new bot's templates (issue #287, Pencil section 41): six for everyday life (Home, Money, Health, Travel, Studies, My day)
// on the first tab, the technical ones under "For coders". Each comes with two routines that are made paused: they do nothing
// until the person turns them on. The words are looked up when read (`labels.ts` says why): `botTemplate.<id>.<part>` and
// `botTemplate.routine.<id>.<part>`. Making the bot is the form's (useNewBotForm); making its routines is `addTemplateRoutines`.
import { t } from "../i18n.ts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { uuid } from "../t3.ts";
import { routineInput, saveRoutine, type RoutineSchedule } from "../routines.ts";
import type { Bot } from "../types.ts";
import { CUSTOM_ROLE, initialDraft, ROLE_MAX, type NewBotDraft } from "./newBot.ts";

export type TemplateGroup = "everyday" | "coders";

export type TemplateRoutine = { id: string; title: string; prompt: string; schedule: RoutineSchedule };

export type BotTemplate = {
  id: string;
  group: TemplateGroup;
  shape: string;
  color: string;
  name: string;
  /** What it helps with, on its card and as the bot's job. */
  sub: string;
  instructions: string;
  routines: TemplateRoutine[];
};

const WEEKDAYS = [1, 2, 3, 4, 5];
const at = (timeOfDay: string, weekdays?: number[]): RoutineSchedule =>
  ({ type: "fixed_time", timeOfDay, ...(weekdays ? { weekdays } : {}) }) as RoutineSchedule;
const HOURLY = { type: "interval", everyMs: 3_600_000 } as RoutineSchedule;

const routine = (id: string, schedule: RoutineSchedule): TemplateRoutine => ({
  id,
  get title() {
    return t(`botTemplate.routine.${id}.title` as MessageKey);
  },
  get prompt() {
    return t(`botTemplate.routine.${id}.prompt` as MessageKey);
  },
  schedule,
});

const template = (
  id: string,
  group: TemplateGroup,
  look: { shape: string; color: string },
  routines: TemplateRoutine[],
): BotTemplate => ({
  id,
  group,
  ...look,
  get name() {
    return t(`botTemplate.${id}.name` as MessageKey);
  },
  get sub() {
    return t(`botTemplate.${id}.sub` as MessageKey);
  },
  get instructions() {
    return t(`botTemplate.${id}.instructions` as MessageKey);
  },
  routines,
});

export const BOT_TEMPLATES: BotTemplate[] = [
  template("home", "everyday", { shape: "dome", color: "magenta" }, [
    routine("bills", at("09:00", [1])),
    routine("groceries", at("09:00", [6])),
  ]),
  template("money", "everyday", { shape: "hex", color: "orange" }, [
    routine("spending", at("18:00", [0])),
    routine("prices", at("10:00")),
  ]),
  template("health", "everyday", { shape: "heart", color: "red" }, [
    routine("medicine", at("08:00")),
    routine("appointments", at("09:00", [1])),
  ]),
  template("travel", "everyday", { shape: "drop", color: "blue" }, [
    routine("tickets", at("07:00")),
    routine("itinerary", at("18:00", [5])),
  ]),
  template("studies", "everyday", { shape: "tablet", color: "violet" }, [
    routine("review", at("19:00", WEEKDAYS)),
    routine("deadlines", at("08:00", [1])),
  ]),
  template("myday", "everyday", { shape: "ball", color: "green" }, [
    routine("morning", at("07:30", WEEKDAYS)),
    routine("email", at("17:00", WEEKDAYS)),
  ]),
  template("reviewer", "coders", { shape: "gem", color: "blue" }, [
    routine("prs", at("09:00", WEEKDAYS)),
    routine("tests", at("02:00")),
  ]),
  template("server", "coders", { shape: "star", color: "green" }, [
    routine("uptime", HOURLY),
    routine("backups", at("03:00")),
  ]),
];

export const templatesIn = (group: TemplateGroup) => BOT_TEMPLATES.filter((entry) => entry.group === group);

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** The template's name, or "Home 2", "Home 3"… when a bot already has it. */
export function freeName(name: string, bots: Record<string, Pick<Bot, "name">>): string {
  const taken = new Set(Object.values(bots).map((bot) => fold(bot.name)));
  if (!taken.has(fold(name))) return name;
  for (let count = 2; ; count++) if (!taken.has(fold(`${name} ${count}`))) return `${name} ${count}`;
}

/** The form filled from a template: its name (free), face, job and instructions, on the model the form already had. */
export function templateDraft(
  entry: BotTemplate,
  base: NewBotDraft,
  bots: Record<string, Pick<Bot, "name">>,
): NewBotDraft {
  return {
    ...initialDraft(base.model),
    environmentId: base.environmentId,
    name: freeName(entry.name, bots),
    avatar: { shape: entry.shape, color: entry.color, material: "flat", avatarImage: null, avatarDefinition: null },
    role: CUSTOM_ROLE,
    customRole: entry.sub.slice(0, ROLE_MAX),
    instructions: entry.instructions,
  };
}

/**
 * The template's routines for the bot just made, paused: they never run until the person turns them on. Returns how many
 * could not be made (the bot exists either way; the caller says so).
 */
export async function addTemplateRoutines(entry: BotTemplate, bot: Bot): Promise<number> {
  let failed = 0;
  for (const item of entry.routines) {
    try {
      await saveRoutine({
        ...routineInput({ bot, title: item.title, prompt: item.prompt, schedule: item.schedule, commandId: uuid() }),
        enabled: false,
      });
    } catch {
      failed += 1;
    }
  }
  return failed;
}
