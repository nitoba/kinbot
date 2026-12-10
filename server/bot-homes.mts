// Where a bot lives in T3: its project, its main conversation and the machine they are on (#237). It says which T3 conversations a
// bot's access level, approval rules and connectors reach, so a bot must not write it. It used to be in the bot's own
// `.bot/bot.json`; now it is in `~/.config/kinbot/keys/<install>/bot-homes.json`, beside bot-settings.json (#197), which the isolation
// wrapper hides whole. A `bot.json` still carries a copy, for an older version put back and for another machine of the cluster; it is
// only ever read for a bot this file doesn't know yet, once, and then held until T3 says it is right (`checkHome`).
import { promises as fs } from "node:fs";
import { samePath } from "./adopted-bots.mts";
import type { BotPlacement } from "./bot-placement.mts";
import { replaceFile } from "./safe-write.mts";

export type HomeFields = {
  projectId: string | null;
  mainThreadId: string | null;
  homeEnvironmentId?: string;
  activeEnvironmentId?: string;
  placementEpoch?: number;
  placements?: Record<string, BotPlacement>;
  /** The launch of a main conversation the provisioner reserved (its ids are the bot's as soon as T3 answers). */
  provisioningMain?: unknown;
};
/** The fields that live here, wherever they show up: what a bot's `bot.json` says about them is a claim, never the answer. */
export const HOME_FIELDS = [
  "projectId",
  "mainThreadId",
  "homeEnvironmentId",
  "activeEnvironmentId",
  "placementEpoch",
  "placements",
  "provisioningMain",
] as const;

/** What a bot.json said, taken once. */
export type HomeClaim = {
  projectId: string | null;
  mainThreadId: string | null;
  /** Another machine's T3; absent for this one. */
  environmentId?: string;
  placementEpoch?: number;
};
/**
 * Why a bot's home isn't known for sure, as the app sees it:
 *  - `unchecked`: T3 hasn't been asked yet; `waiting`: it was, and didn't answer (it is asked again).
 *  - `project`: the T3 project it named is another folder's. `thread`: the conversation isn't in its project, or is gone.
 *  - `confirm`: it may be right, and only the owner can say (`keep`).
 *  - `unreadable`: the file itself can't be read.
 */
export type HomeProblem = "unchecked" | "waiting" | "unreadable" | OwnersProblem;
type OwnersProblem = "project" | "thread" | "confirm";

export type BotHome = HomeFields & {
  /** Waiting to be checked, or for the owner. The fields above stay what they were meanwhile. */
  claim?: HomeClaim;
  problem?: OwnersProblem;
  /** The claimed conversation's title, for the owner to know it by. */
  title?: string;
  /** This file was lost: a claim read after that is only the owner's to accept. */
  lost?: boolean;
};

const isString = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 256;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isEpoch = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** `value` without the fields that live here: what may come from a bot's file. */
export function withoutHome<T extends object>(value: T): Omit<T, (typeof HOME_FIELDS)[number]> {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !(HOME_FIELDS as readonly string[]).includes(key)),
  ) as Omit<T, (typeof HOME_FIELDS)[number]>;
}
/** Only the fields that live here, the ones `value` has. */
export function onlyHome(value: object): Partial<HomeFields> {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => (HOME_FIELDS as readonly string[]).includes(key)),
  ) as Partial<HomeFields>;
}

/** The place a bot.json claims, or null when it claims none (a bot that has no conversation yet). */
export function claimOf(meta: object): HomeClaim | null {
  const { projectId, mainThreadId, activeEnvironmentId, placementEpoch } = meta as Record<string, unknown>;
  const elsewhere = isString(activeEnvironmentId) && activeEnvironmentId !== "local";
  if (!isString(projectId) && !isString(mainThreadId) && !elsewhere) return null;
  return {
    projectId: isString(projectId) ? projectId : null,
    mainThreadId: isString(mainThreadId) ? mainThreadId : null,
    ...(elsewhere ? { environmentId: activeEnvironmentId } : {}),
    ...(isEpoch(placementEpoch) ? { placementEpoch } : {}),
  };
}

/** Where a claim that holds puts the bot. */
export function homeOf(claim: HomeClaim, at = new Date().toISOString()): HomeFields {
  const { projectId, mainThreadId, environmentId, placementEpoch } = claim;
  return {
    projectId,
    mainThreadId,
    ...(placementEpoch !== undefined ? { placementEpoch } : {}),
    ...(environmentId
      ? {
          homeEnvironmentId: environmentId,
          activeEnvironmentId: environmentId,
          ...(projectId && mainThreadId
            ? {
                placements: {
                  [environmentId]: { environmentId, projectId, mainThreadId, role: "active", updatedAt: at },
                },
              }
            : {}),
        }
      : {}),
  };
}

/** A bot with no conversation T3 made yet: the provisioner starts one. */
export const NO_HOME: HomeFields = { projectId: null, mainThreadId: null };

/** An entry of the gateway's own file. */
function parseHome(value: unknown): BotHome {
  if (!isObject(value)) return { ...NO_HOME, lost: true };
  const { problem, title, lost, claim } = value;
  // A claim with nothing in it is one too: the bot whose record was lost, and whose file names no conversation.
  const held = isObject(claim)
    ? (claimOf({ ...claim, activeEnvironmentId: claim.environmentId }) ?? { projectId: null, mainThreadId: null })
    : null;
  return {
    ...NO_HOME,
    ...(isString(value.projectId) ? { projectId: value.projectId } : {}),
    ...(isString(value.mainThreadId) ? { mainThreadId: value.mainThreadId } : {}),
    ...(isString(value.homeEnvironmentId) ? { homeEnvironmentId: value.homeEnvironmentId } : {}),
    ...(isString(value.activeEnvironmentId) ? { activeEnvironmentId: value.activeEnvironmentId } : {}),
    ...(isEpoch(value.placementEpoch) ? { placementEpoch: value.placementEpoch } : {}),
    ...(isObject(value.placements) ? { placements: value.placements as Record<string, BotPlacement> } : {}),
    ...(isObject(value.provisioningMain) ? { provisioningMain: value.provisioningMain } : {}),
    ...(held ? { claim: held } : {}),
    ...(problem === "project" || problem === "thread" || problem === "confirm" ? { problem } : {}),
    ...(typeof title === "string" ? { title } : {}),
    ...(lost === true ? { lost } : {}),
  };
}

/** The saved homes. The bot registry is the only one that uses it, one operation at a time. */
export type BotHomeStore = {
  /** Rejects when the file isn't there or can't be read: no bot's home is known then. */
  all: () => Promise<ReadonlyMap<string, BotHome>>;
  /** Rejects, and writes nothing, when the file can't be read. */
  change: (apply: (homes: Map<string, BotHome>) => void) => Promise<void>;
};

const save = (file: string, homes: ReadonlyMap<string, BotHome>) =>
  replaceFile(file, JSON.stringify(Object.fromEntries(homes), null, 2) + "\n", 0o600);

export function createBotHomeStore({
  file,
  beforeWrite = () => {},
}: {
  file: string;
  /** Run before every write: it throws when the keys' folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
}): BotHomeStore {
  // The bots are listed many times a second, so the file is parsed again only once it changed.
  let last: { stamp: string; homes: ReadonlyMap<string, BotHome> } | null = null;
  async function read(): Promise<ReadonlyMap<string, BotHome>> {
    try {
      const { mtimeNs, size, ino } = await fs.lstat(file, { bigint: true });
      const stamp = `${mtimeNs}:${size}:${ino}`;
      if (last?.stamp === stamp) return last.homes;
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!isObject(parsed)) throw new Error("not a JSON object");
      last = { stamp, homes: new Map(Object.entries(parsed).map(([slug, value]) => [slug, parseHome(value)])) };
      return last.homes;
    } catch (error) {
      last = null;
      throw new Error(
        `Kinbot couldn't read ${file}, so it doesn't know which conversation is each bot's. Fix or remove that file, then restart Kinbot.`,
        { cause: error },
      );
    }
  }
  return {
    all: read,
    change: async (apply) => {
      const homes = new Map(await read());
      apply(homes);
      beforeWrite();
      await save(file, homes);
    },
  };
}

/** A store that keeps nothing on disk, for a registry made without the gateway's. */
export function memoryBotHomes(homes = new Map<string, BotHome>()): BotHomeStore {
  return { all: async () => new Map(homes), change: async (apply) => apply(homes) };
}

const exists = (target: string) =>
  fs.lstat(target).then(
    () => true,
    () => false,
  );

/**
 * Makes the file, at the first start of a version that has it. Each bot's `bot.json` is then taken in as the registry meets it, and
 * checked. `mark` is a second note of it, with the app's data (read-only to an isolated bot): when the mark is there and the file isn't
 * (the keys' folder was removed, or KINBOT_HOME moved), what a bot.json says now is only the owner's to accept.
 */
export async function prepareBotHomes({
  file,
  mark,
  slugs,
  beforeWrite = () => {},
  warn = () => {},
}: {
  file: string;
  mark: string;
  /** Every bot there is, whatever its metadata says. */
  slugs: () => Promise<string[]>;
  beforeWrite?: () => void;
  warn?: (message: string) => void;
}): Promise<void> {
  const marked = await exists(mark);
  if (!(await exists(file))) {
    const lost = marked ? await slugs() : [];
    beforeWrite();
    await save(file, new Map(lost.map((slug) => [slug, { ...NO_HOME, lost: true }])));
    if (marked) warn(`[bots] ${file} was gone: confirm each bot's conversation in Needs you.`);
  }
  if (!marked) await replaceFile(mark, "");
}

// ---------- checking a claim against T3 ----------

export type HomeProject = { id: string; workspaceRoot?: string | null };
export type HomeThread = {
  id: string;
  projectId?: string | null;
  title?: string | null;
  deletedAt?: string | null;
  lineage?: { sideChat?: boolean; workflowStep?: boolean } | null;
};
/** T3, on this machine (no environment id) or another. Every call rejects when that T3 doesn't answer. */
export type HomeT3 = {
  /** This machine's own environment id: a claim that names it is a claim about here. Null when there is none to know. */
  localId: () => Promise<string | null>;
  /** The projects that aren't deleted. */
  projects: (environmentId?: string) => Promise<HomeProject[]>;
  /** Null: T3 answered that it has no such thread. */
  thread: (threadId: string, environmentId?: string) => Promise<HomeThread | null>;
};
/** `claim`: the claim as T3 bore it out, for the owner to accept. */
export type HomeVerdict = { home: HomeFields; problem?: OwnersProblem; title?: string; claim?: HomeClaim };

/** A system with /home linked to /var/home has two names for one folder. */
const real = (folder: string) => fs.realpath(folder).catch(() => folder);

/**
 * What T3 says about a claim. The project is the one whose folder is the bot's, and the conversation is in it; a side chat or a
 * workflow step is nobody's main conversation (an access level never reaches one). Rejects when T3 doesn't answer.
 *  - `lost`: the owner confirms a claim that holds, and chooses when there is none.
 *  - No project is the bot's and T3 doesn't know the one claimed: it was deleted, and the provisioner makes it again.
 *  - On another machine the folder may be another one, so the claim holds only when no project on this machine has the bot's folder.
 */
export async function checkHome(
  { claim: said, workspaceRoot, lost = false }: { claim: HomeClaim; workspaceRoot: string; lost?: boolean },
  t3: HomeT3,
): Promise<HomeVerdict> {
  const { environmentId: named, ...local } = said;
  const claim: HomeClaim = named && named === (await t3.localId()) ? local : said;
  const here = await t3.projects();
  const folder = await real(workspaceRoot);
  const atFolder: HomeProject[] = [];
  for (const project of here)
    if (project.workspaceRoot && samePath(await real(project.workspaceRoot), folder)) atFolder.push(project);
  const mine = atFolder.find((project) => project.id === claim.projectId) ?? atFolder[0] ?? null;
  const unknown: HomeFields = { projectId: mine?.id ?? null, mainThreadId: null };
  const { environmentId } = claim;

  const projects = environmentId ? await t3.projects(environmentId) : here;
  const project = environmentId ? projects.find((candidate) => candidate.id === claim.projectId) : mine;
  if (!project) {
    const elsewhere = !!environmentId || projects.some((candidate) => candidate.id === claim.projectId);
    return elsewhere ? { home: unknown, problem: "project" } : { home: NO_HOME };
  }
  const found: HomeClaim = { ...claim, projectId: project.id };
  let title: string | undefined;
  if (claim.mainThreadId) {
    const thread = await t3.thread(claim.mainThreadId, environmentId);
    if (
      !thread ||
      thread.deletedAt ||
      thread.projectId !== project.id ||
      thread.lineage?.sideChat === true ||
      thread.lineage?.workflowStep === true
    )
      return { home: unknown, problem: "thread" };
    title = thread.title ?? undefined;
  } else if (lost) {
    // The record was lost and there is no conversation to confirm: whether to start one is the owner's too.
    return { home: unknown, problem: "thread" };
  }
  if (lost || (environmentId && mine))
    return { home: unknown, problem: "confirm", claim: found, ...(title ? { title } : {}) };
  return { home: homeOf(found) };
}
