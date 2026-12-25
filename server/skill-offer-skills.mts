// What an offer does to a bot's own skills (skill-offers.mts): reads what is there, writes the new one as the bot's own change to
// itself (self-changes.mts, with Undo), and finds one that does much the same already.
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { folderInside } from "./safe-write.mts";
import type { ChangingBot, SubjectOf } from "./self-change-mcp.mts";
import type { SelfChanges } from "./self-changes.mts";
import { SKILL_NAME } from "./self-changes.mts";
import { sameWork, type Work } from "./skill-offer-same.mts";
import type { OfferSkills } from "./skill-offers.mts";
import { SKILL_FOLDERS } from "./skills-source.mts";
import { parseFrontmatter, readText } from "./skills-tree.mts";

const MAX_LOOKED = 200;

const homes = (root: string, name = "") => SKILL_FOLDERS.map((folder) => path.join(root, folder, name));

/** The bot's own skill of that name when it is only words (one SKILL.md with no permission in it), else null. */
async function onlyWords(root: string, name: string) {
  let text: string | null = null;
  for (const dir of homes(root, name)) {
    const files = await readdir(dir).catch(() => []);
    if (files.some((file) => file !== "SKILL.md")) return null;
    text ??= await readText(dir, "SKILL.md");
  }
  if (text === null) return null;
  const { meta, body } = parseFrontmatter(text);
  if (meta.invalid || meta.hooks || meta.allowedTools) return null;
  const heading = /^#\s+(.{1,80})$/mu.exec(body)?.[1]?.trim();
  return { title: heading || name.replaceAll("-", " "), when: meta.description ?? "" };
}

export function createOfferSkills({
  bot: botOf,
  changes,
  subjectOf,
  records,
  onChange = () => {},
}: {
  /** The bot, when its folder is on this computer. */
  bot: (slug: string) => Promise<ChangingBot | null>;
  changes: SelfChanges;
  subjectOf: SubjectOf;
  /** What came from the store, or from the owner's own skills: it is updated from there, never improved here. */
  records: { get(slug: string): Promise<Record<string, unknown>> };
  onChange?: (slug: string) => void;
}): OfferSkills & {
  similar(slug: string, work: Work, named: string | null): Promise<{ name: string; title: string } | null>;
} {
  async function found(slug: string) {
    const bot = await botOf(slug);
    if (!bot) throw Object.assign(new Error("Bot not found"), { status: 404 });
    return bot;
  }

  return {
    async read(slug, name) {
      const bot = await found(slug);
      const text = await subjectOf(bot, { kind: "skill", target: name }).read();
      let taken = false;
      if (text === null)
        for (const dir of homes(bot.workspaceRoot, name)) if (await lstat(dir).catch(() => null)) taken = true;
      return { text, taken };
    },
    async write(slug, name, file, words) {
      const bot = await found(slug);
      const change = await changes.apply(
        bot.slug,
        { kind: "skill", target: name, ...words },
        subjectOf(bot, { kind: "skill", target: name }),
        file,
      );
      if (!change) throw new Error("the skill was already there, word for word");
      onChange(slug);
      return change.id;
    },
    async instructions(slug) {
      return (await subjectOf(await found(slug), { kind: "instructions", target: "" }).read()) ?? "";
    },
    async instructionsProblem(slug, text) {
      const subject = subjectOf(await found(slug), { kind: "instructions", target: "" });
      return (await subject.problem?.(text)) ?? null;
    },
    async instruct(slug, { before, after }, words) {
      const bot = await found(slug);
      const subject = subjectOf(bot, { kind: "instructions", target: "" });
      if (((await subject.read()) ?? "") !== before) return null;
      const change = await changes.apply(bot.slug, { kind: "instructions", target: "", ...words }, subject, after);
      if (change) onChange(slug);
      return change?.id ?? null;
    },
    async undo(slug, changeId) {
      const bot = await botOf(slug);
      if (!bot) return true; // Gone, and its skill with it
      const result = await changes.undo(slug, changeId, (change) => subjectOf(bot, change));
      if (result.ok) onChange(slug);
      return result.ok || result.reason === "undone" || result.reason === "gone";
    },
    async similar(slug, work, named) {
      const { workspaceRoot: root } = await found(slug);
      const fromStore = await records.get(slug);
      const names = new Set<string>();
      for (const [index, folder] of homes(root).entries())
        if (await folderInside(root, path.join(root, SKILL_FOLDERS[index]!)).catch(() => false))
          for (const name of await readdir(folder)) if (SKILL_NAME.test(name) && !(name in fromStore)) names.add(name);
      for (const name of named && names.has(named) ? [named] : [...names].slice(0, MAX_LOOKED)) {
        const own = await onlyWords(root, name);
        if (own && (name === named || sameWork(own, work))) return { name, title: own.title.slice(0, 80) };
      }
      return null;
    },
  };
}
