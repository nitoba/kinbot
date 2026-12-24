// (#297) The tools a bot changes itself with, and (#300) the one it asks for an app with, on the Bots' own tool server ("bot").
//   self_change_instructions / self_change_skill / self_change_setting: the gateway reads what was there, writes the new text
//   and keeps both (`self-changes.mts`); the chat shows the change as one sentence with "What changed" and Undo.
//   app_connect: draws a "Connect Gmail" card in the chat and nothing else, like ui_show. Connecting is the person's, in the
//   page; when it's done the page tells the bot in a message, and the bot carries on with the request.
import { promises as fs } from "node:fs";
import path from "node:path";
import { isAvatarColor, normalizeHex } from "../shared/avatar-color.mts";
import { APP_CONNECT_LIMITS, appConnectWords } from "../shared/app-connect.mts";
import { removeInside, writeInside } from "./safe-write.mts";
import {
  BOT_SETTINGS,
  changeWords,
  isBotSetting,
  SKILL_NAME,
  type ChangeSubject,
  type SelfChange,
  type SelfChanges,
} from "./self-changes.mts";
import { SKILL_FOLDERS } from "./skills-source.mts";
import type { ExtraTools } from "./vault-mcp.mts";
import { THREAD_ID_HELP } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Args = Record<string, unknown>;

/** The bot as these tools need it. */
export type ChangingBot = { slug: string; workspaceRoot: string };

const threadId = {
  type: "string",
  description: THREAD_ID_HELP,
};
const summary = {
  type: "string",
  description:
    'One short sentence in the first person, in the chat\'s language, saying what you changed ("Adjusted my instructions", "Fixed the Invoices skill"). The person sees it as the card\'s title.',
};
const detail = {
  type: "string",
  description: 'One line on what it means for them ("Bank emails now come in 3 lines."). Optional.',
};

export const SELF_CHANGE_TOOLS = [
  {
    name: "self_change_instructions",
    title: "Change your instructions",
    description:
      "Replace your standing instructions (the part of your instructions the person writes and sees in the Instructions tab) with new text. Use this, never a file edit, when you change how you work: the person sees one line with what changed and can undo it. Send the whole new text, not a part. When other people talk with you, nothing changes yet: the owner sees a card with every line and says yes or no.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The whole new text, plain prose." },
        asked: {
          type: "boolean",
          description:
            "true only when the owner, after saying no to a change of yours, asked you for this one themselves, in this conversation, and it is only theirs.",
        },
        summary,
        detail,
        threadId,
      },
      required: ["text", "summary", "threadId"],
    },
  },
  {
    name: "self_change_skill",
    title: "Add, change or remove one of your skills",
    description:
      "Write one of your skills' SKILL.md whole (a new skill, or a fix to one), or remove a skill you made. Use this, never a file edit, so the person sees one line with what changed and can undo it. When other people talk with you this writes nothing and says what to do instead; removing always works.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The skill's folder name: lower case letters, digits and hyphens." },
        text: { type: "string", description: "The whole SKILL.md, frontmatter included. Leave out to remove." },
        remove: { type: "boolean", description: "true removes the skill." },
        summary,
        detail,
        threadId,
      },
      required: ["name", "summary", "threadId"],
    },
  },
  {
    name: "self_change_setting",
    title: "Change your name, job line or colour",
    description: `Change one of your own settings: ${BOT_SETTINGS.join(", ")} (your name, the few words that say your job, your colour: a colour name or "#rrggbb"). The model you run on and how apps ask for approval are the person's, in Settings, never yours to change.`,
    inputSchema: {
      type: "object",
      properties: {
        setting: { type: "string", enum: [...BOT_SETTINGS] },
        value: { type: "string" },
        summary,
        detail,
        threadId,
      },
      required: ["setting", "value", "summary", "threadId"],
    },
  },
  {
    name: "app_connect",
    title: "Ask the person to connect an app",
    description:
      "When a request needs an app that isn't connected (their Gmail, Google Calendar, Notion…), show a card that connects it right there, then stop and wait. Don't explain how to connect it. When they connect it, a message tells you so: carry on with the request from there. If they don't, offer what you can do without it.",
    inputSchema: {
      type: "object",
      properties: {
        app: {
          type: "string",
          description: `The app's name as people know it ("Gmail"), at most ${APP_CONNECT_LIMITS.app} characters.`,
        },
        why: {
          type: "string",
          description: `One line in the chat's language on what you'll use it for ("To read the bank's emails."), at most ${APP_CONNECT_LIMITS.why} characters.`,
        },
      },
      required: ["app", "why"],
    },
  },
] as const;

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const refuse = (message: string) => Object.assign(new Error(message), { status: 400 });

/** A file of the bot's, read without following a link at its name; null when it isn't there. */
async function readPlain(file: string): Promise<string | null> {
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat) return null;
  if (!stat.isFile()) throw refuse(`${path.basename(file)} is a link or not a file, so nothing was changed.`);
  return fs.readFile(file, "utf8");
}

export function skillSubject(root: string, name: string): ChangeSubject {
  if (!SKILL_NAME.test(name)) throw refuse("name must be lower case letters, digits and hyphens.");
  const files = SKILL_FOLDERS.map((folder) => path.join(root, folder, name, "SKILL.md"));
  return {
    async read() {
      for (const file of files) {
        const text = await readPlain(file);
        if (text !== null) return text;
      }
      return null;
    },
    async holds(value) {
      for (const file of files) if ((await readPlain(file).catch(() => undefined)) !== value) return false;
      return true;
    },
    async write(value) {
      for (const file of files) {
        if (value === null) {
          await removeInside(root, file);
          await removeInside(root, path.dirname(file), "empty folder");
        } else await writeInside(root, file, value);
      }
    },
  };
}

export function settingSubject(root: string, setting: string): ChangeSubject {
  if (!isBotSetting(setting)) throw refuse(`setting is one of ${BOT_SETTINGS.join(", ")}.`);
  const file = path.join(root, ".bot", "bot.json");
  const profile = async () => {
    const text = await readPlain(file);
    const value: unknown = text === null ? {} : JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw refuse("Your bot.json isn't readable.");
    return value as Record<string, unknown>;
  };
  return {
    async read() {
      const value = (await profile())[setting];
      return typeof value === "string" ? value : null;
    },
    async write(value) {
      const next = await profile();
      if (value === null) delete next[setting];
      else next[setting] = value;
      await writeInside(root, file, `${JSON.stringify(next, null, 2)}\n`);
    },
  };
}

function settingValue(setting: string, raw: unknown): string {
  const value = typeof raw === "string" ? raw.replace(/\s+/gu, " ").trim() : "";
  if (setting === "color") {
    const color = normalizeHex(value) ?? value.toLowerCase();
    if (!isAvatarColor(color)) throw refuse('color is a colour name or "#rrggbb".');
    return color;
  }
  const max = setting === "name" ? 40 : 80;
  if (!value || value.length > max) throw refuse(`${setting} is 1 to ${max} characters.`);
  return value;
}

/** The new instructions, for the owner's yes: what the bot is told. */
export type InstructionsAsk = (
  slug: string,
  wanted: { text: string; summary: string; detail: string; threadId: string; asked: boolean },
  auth: { botSlug: string; conversation?: string | null },
) => Promise<ToolResult>;
/** What a skill written by the bot alone is answered with when others would hear it. */
const SKILL_ASKS = {
  changed: false,
  needsYes: true,
  note: "Nothing was written. Other people talk with you, and a skill of yours is in every conversation, so the owner says yes to it first. If they asked you for it in a chat of theirs alone, call skill_offer with asked: true, and improves when it changes one you have: they see a card with the steps. It carries words only. If it needs commands, files, permissions or a longer text, don't work around it: say so plainly, and that they can add it themselves in your Skills window.",
};

/** The subject a recorded change was made on, for its Undo. */
export type SubjectOf = (bot: ChangingBot, change: Pick<SelfChange, "kind" | "target">) => ChangeSubject;

export function createSelfChangeTools({
  changes,
  bot: botOf,
  subjectOf,
  asksFirst = async () => false,
  instruct,
  onChange = () => {},
  log = () => {},
}: {
  changes: SelfChanges;
  /** The bot the tool server says is calling, with its folder. */
  bot: (found: { slug: string }) => Promise<ChangingBot | null>;
  subjectOf: SubjectOf;
  /** Whether what is in the bot's folder reaches somebody besides the owner (skill-offer-parts.mts `heardBy`); in doubt, yes. */
  asksFirst?: (slug: string) => Promise<boolean>;
  /** Shows the owner a change to such a bot's instructions, and writes nothing (skill-offer-instructions.mts). */
  instruct?: InstructionsAsk;
  /** Tell the pages (the bot's name or colour may have changed). */
  onChange?: (slug: string) => void;
  log?: (line: string) => void;
}): ExtraTools {
  return {
    tools: SELF_CHANGE_TOOLS,
    instructions:
      "Also self_change_instructions, self_change_skill and self_change_setting: how you change your own instructions, skills, name or colour (the person sees one line and can undo it; never edit those files directly). And app_connect: when a request needs an app that isn't connected, it shows a card to connect it; wait for the message that says it's connected.",
    async call(name, args: Args, context): Promise<ToolResult> {
      try {
        if (name === "app_connect") {
          const words = appConnectWords(args.app, args.why);
          if ("error" in words) return fail(words.error);
          log(`${context.auth.botSlug ?? "bot"}: app_connect ${words.app}`);
          return json({
            shown: true,
            note: `The card asking to connect ${words.app} is in the chat. Stop here: when it's connected, a message says so and you carry on with the request. Don't explain how to connect it.`,
          });
        }
        const found = await context.botFor(args.threadId);
        const bot = await botOf(found);
        // A bot on another machine changes itself there, by hand, as before: no Undo for it yet.
        if (!bot)
          return fail(
            "Your folder isn't on this machine, so there is no Undo here: edit the file itself (your name and label in .bot/bot.json, your instructions after the managed block in AGENTS.md, a skill's SKILL.md) and tell the person in one line what you changed.",
          );
        const words = changeWords(args.summary, args.detail);
        let kind: SelfChange["kind"];
        let target = "";
        let next: string | null;
        switch (name) {
          case "self_change_instructions":
            if (typeof args.text !== "string") return fail("text is required: the whole new instructions.");
            kind = "instructions";
            next = args.text;
            break;
          case "self_change_skill":
            kind = "skill";
            target = String(args.name ?? "");
            if (args.remove === true) next = null;
            else if (typeof args.text === "string" && args.text.trim()) next = args.text;
            else return fail("text is required (the whole SKILL.md), or remove: true.");
            break;
          case "self_change_setting":
            kind = "setting";
            target = String(args.setting ?? "");
            next = settingValue(target, args.value);
            break;
          default:
            return fail(`Unknown tool ${name}`);
        }
        if (next !== null && kind !== "setting" && (await asksFirst(bot.slug).catch(() => true))) {
          if (kind === "skill") return json(SKILL_ASKS);
          if (!instruct) return fail("The owner changes your instructions in the Instructions tab.");
          return await instruct(
            bot.slug,
            { text: next, ...words, threadId: String(args.threadId), asked: args.asked === true },
            context.auth as { botSlug: string; conversation?: string | null },
          );
        }
        const change = await changes.apply(
          bot.slug,
          { kind, target, ...words },
          subjectOf(bot, { kind, target }),
          next,
        );
        if (!change) return json({ changed: false, note: "That is already how it is: nothing changed." });
        log(`${bot.slug}: ${name} ${change.id}`);
        onChange(bot.slug);
        return json({
          changed: true,
          changeId: change.id,
          note: "The person sees this change as one line with Undo. Don't describe it again at length.",
        });
      } catch (error) {
        return fail(String((error as { message?: unknown } | null)?.message ?? error));
      }
    },
  };
}
