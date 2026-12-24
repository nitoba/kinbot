// "From your computer" as the page sees it (server/routes/computer-skills.mts): the owner's own skills of Claude Code and Codex. The
// server's owner alone reads them; every name and description in an answer is somebody's text and is drawn as plain text.
import type {
  ComputerReview,
  ComputerRuns,
  ComputerSkill,
  ComputerSkills,
  CopyOutcome,
  OriginalChange,
  ReviewedSkill,
} from "../../../../shared/skills-computer.mts";
import { plainText } from "../../../../shared/plain-text.mts";
import { foldIncludes } from "../../../../shared/fold.mts";
import { apiRequest } from "../api";
import type { FileChange } from "./skillsStore";

const route = (path = "", query: Record<string, string> = {}) =>
  `/api/computer-skills${path}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ""}`;
const get = <T>(path?: string, query?: Record<string, string>) =>
  apiRequest<T>(route(path, query), { cache: "no-store" });
const post = <T>(path: string, body: object) =>
  apiRequest<T>(route(path), { method: "POST", body: JSON.stringify(body) });

export const listComputerSkills = async (): Promise<ComputerSkill[]> =>
  (await get<ComputerSkills>()).skills.map((skill) => ({
    ...skill,
    name: plainText(skill.name),
    description: plainText(skill.description),
  }));
export const reviewSkills = (bot: string, ids: string[]) => post<ComputerReview>("/review", { bot, ids });
/** The yes, to what was on the screen: each skill by the hash it was shown with. */
export const copySkills = (bot: string, items: { id: string; hash: string; as: string; name: string }[]) =>
  post<CopyOutcome>("/copy", { bot, items, confirm: true });
export type FilesDiff = { files: FileChange[]; notes: string[] };
export const compareSkill = (bot: string, name: string, hash: string) =>
  get<FilesDiff>("/compare", { bot, name, hash });
export const originalChanges = async (bot: string) =>
  (await get<{ changes: OriginalChange[] }>("/changes", { bot })).changes;
export type OriginalDiff = FilesDiff & {
  id: string;
  hash: string;
  copiedAt: string;
  runs: ComputerRuns;
  heard: boolean;
};
export const originalChange = (bot: string, name: string) => get<OriginalDiff>("/change", { bot, name });
export const keepCopy = async (bot: string, name: string) =>
  (await post<{ changes: OriginalChange[] }>("/keep", { bot, name })).changes;

export type AppFilter = "all" | "claude" | "codex";
export const matching = (skills: readonly ComputerSkill[], app: AppFilter, query: string) =>
  skills.filter(
    (skill) =>
      (app === "all" || skill.apps.includes(app)) && foldIncludes(`${skill.name} ${skill.description}`, query.trim()),
  );

export const runsAnything = ({ programs, inline, hooks, allowedTools, partial }: ComputerRuns) =>
  programs > 0 || inline.length > 0 || hooks || allowedTools !== null || partial;

/**
 * How many bring something that runs, and whether all of it only runs when the bot decides to: a hook and an opening command don't, and
 * nobody can say it of one that wasn't read whole.
 */
export function bringPrograms(all: readonly ComputerRuns[]) {
  const bring = all.filter(({ programs, inline, hooks }) => programs > 0 || inline.length > 0 || hooks);
  return {
    count: bring.length,
    whenUsed: bring.every(({ inline, hooks, partial }) => !inline.length && !hooks && !partial),
  };
}

/** What was decided about each skill that was checked: left out, or kept under another name beside the bot's. */
export type Choice = "leave" | "both";
/** What a yes would copy: what the bot has already, just the same, needs nothing, and a taken name waits for an answer. */
export function toCopy(ready: readonly ReviewedSkill[], choices: Readonly<Record<string, Choice | undefined>>) {
  return ready.flatMap((skill) => {
    const choice = choices[skill.id];
    if (choice === "leave" || skill.has?.same) return [];
    const free = !skill.has || skill.has.update;
    if (!free && choice !== "both") return [];
    return [{ id: skill.id, hash: skill.hash, as: free ? skill.as : skill.has!.both, name: skill.name, skill }];
  });
}
