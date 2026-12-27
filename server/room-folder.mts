// One project folder for a room's bots (beta, `roomFolder`). While a conversation of the room answers, Claude loads the folder's
// CLAUDE.md and skills and may read and write its files; the bot's own folder stays where it works.
//
// Claude does that only when it is started with `--add-dir <folder>` and CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1, and T3 takes
// arguments and variables per account (provider instance), not per conversation. So each Claude account a member runs on gets a copy with
// those two added (`copyOf`), and the room's messages name the copy. T3 starts the conversation again on it with all that was said (both
// have the same Claude folder), and a helper it starts is born on it. No other conversation names a copy, and the account copied is never
// written to: whatever goes wrong here, the other conversations start as before.
//
// A copy stays while a conversation is on it or a message is on its way there, since T3 refuses a message to an account that is gone.
// Nothing is kept of them on disk: their id says the folder and the account, and T3's own settings are the list.
import { createHash } from "node:crypto";
import { promises as fs, constants } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accountOf, isFolderCopy, parseModelSelection, type ModelSelection } from "../shared/model.mts";
import type { RoomFolderMemberReason, RoomFolderReason, RoomFolderView } from "../shared/room-folder.mts";
import { LONGEST_MS } from "../shared/long-work.mts";
import { within } from "./adopted-bots.mts";
import { tr } from "./owner-language.mts";
import { routineSave, type BoundTask } from "./room-routines.mts";
import { withTimeout } from "./timeout.mts";
import { RoomsError, validateFolder, type Room, type RoomMember, type RoomsStore } from "./rooms.mts";

type Rpc = {
  call(tag: string, payload: object, options?: { timeoutMs?: number }): Promise<any>;
  dispatch(command: object, options?: { timeoutMs?: number }): Promise<unknown>;
};
type Variable = { name?: unknown; value?: unknown; sensitive?: boolean; valueRedacted?: boolean };
type Account = { driver?: string; displayName?: string; config?: Record<string, any>; environment?: Variable[] };
type T3Settings = {
  providerInstances?: Record<string, Account>;
  projectSettingsOverrides?: Record<string, { providerInstances?: Record<string, { enabled?: boolean }> } | undefined>;
};
type OnAccount = { modelSelection?: { instanceId?: string } | null };
type Thread = OnAccount & {
  id: string;
  lineage?: { parentThreadId?: string | null; relationshipToParent?: string | null } | null;
  status?: string;
  activityRunStatus?: string | null;
  /** The accounts its runs name, the one still in the queue too: until that one starts, `modelSelection` is the account before. */
  providerInstanceHistory?: string[];
};
/** Why no bot is made of a folder, or no room gets it (the gateway's `folderRefusal`). */
export type FolderRefusal =
  { why: "home" | "bots" | "holds-bots" | "link" | "unreadable" } | { why: "bot"; bot: string };

const CLAUDE = "claudeAgent";
const LOADS_CLAUDE_MD = "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD";
/** The longest `timeout` a command may ask for; one left running in the background is stopped after 2 hours without it. */
const LONGEST_COMMAND = "BASH_MAX_TIMEOUT_MS";
/** T3's own limit for an account's id. */
const MAX_ID = 64;
const CALL = { timeoutMs: 15_000 };
const ACCOUNTS_FRESH_MS = 30_000;
const LIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const isLive = (thread: Thread) => LIVE.has(thread.status ?? "") || LIVE.has(thread.activityRunStatus ?? "");
/** A CLAUDE.md longer than this isn't looked at, nor more files than this told of. */
const MAX_RULES = 256 * 1024;
const MAX_READS = 10;

const folderMark = (folder: string) => createHash("sha256").update(folder).digest("hex").slice(0, 8);
export const copyId = (account: string, folder: string) => `${account}_room-${folderMark(folder)}`;
/** One argument as T3 splits an account's launch arguments. */
const quoted = (value: string) => `"${value.replace(/["\\$`]/g, "\\$&")}"`;

/** The account with the folder loaded, or null when T3 hides values of it, which a copy would lose. */
export function copyOf(account: Account | undefined, folder: string): Account | null {
  const environment = account?.environment ?? [];
  if (environment.some((variable) => variable.valueRedacted === true || variable.sensitive === true)) return null;
  const own = String(account?.config?.launchArgs ?? "").trim();
  return {
    ...account,
    driver: CLAUDE,
    displayName: `${account?.displayName ?? "Claude"} · ${path.basename(folder)}`,
    // First, and in one piece: what the owner wrote may end in `--` or begin with a value.
    config: { ...account?.config, launchArgs: [`--add-dir=${quoted(folder)}`, own].filter(Boolean).join(" ") },
    environment: [
      ...environment.filter((variable) => variable.name !== LOADS_CLAUDE_MD && variable.name !== LONGEST_COMMAND),
      { name: LOADS_CLAUDE_MD, value: "1", sensitive: false },
      { name: LONGEST_COMMAND, value: String(LONGEST_MS), sensitive: false },
    ],
  };
}

/**
 * The folder's rules Claude leaves out when it loads the folder as another one: its AGENTS.md, and what its CLAUDE.md brings in with `@`,
 * which there waits for a yes nobody is asked for. Only those that are in the folder, and not what they bring in themselves.
 */
export async function leftToRead(folder: string): Promise<string[]> {
  const found = new Set<string>();
  const add = async (file: string) => {
    if (found.size >= MAX_READS || file.length > 1_000 || !within(folder, file)) return;
    if ((await fs.stat(file).catch(() => null))?.isFile())
      found.add(path.relative(folder, file).replaceAll(path.sep, "/"));
  };
  await add(path.join(folder, "AGENTS.md"));
  for (const own of ["CLAUDE.md", ".claude/CLAUDE.md"]) {
    const file = path.join(folder, own);
    const seen = await fs.stat(file).catch(() => null);
    if (!seen?.isFile() || seen.size > MAX_RULES) continue;
    const text = (await fs.readFile(file, "utf8").catch(() => "")).replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, "");
    for (const [, name] of [...text.matchAll(/(?<!\S)@(\S+)/g)].slice(0, 50))
      await add(path.resolve(path.dirname(file), name!.replace(/[.,;:)]+$/, "")));
  }
  return [...found];
}

/** T3 has the first Claude account before it is written out. */
const onClaude = (accounts: Record<string, Account>, id: string) =>
  accounts[id] ? accounts[id].driver === CLAUDE : id === CLAUDE;

type Problem = { reason: RoomFolderReason; message: string };
const problem = (reason: Exclude<RoomFolderReason, "refused" | "bot">): Problem => ({
  reason,
  message: tr(`roomFolder.why.${reason}`),
});

const settingsOf = async (t3: Rpc): Promise<T3Settings> => (await t3.call("server.getSettings", {}, CALL)) ?? {};
const mutate = (t3: Rpc, providerInstanceMutation: object) =>
  t3.call("server.updateSettings", { patch: {}, providerInstanceMutation }, CALL);

export type FolderTurn = {
  /** The folder the member's prompt names; null: none, or one it can't reach. */
  folder: string | null;
  /** Files of it with rules that don't load by themselves (`leftToRead`), which the prompt names too. */
  reads?: string[];
  /** The account and model its message goes on, when not the one its conversation is on. */
  selection?: ModelSelection;
  /** Only when it goes on the copy: the account that one is of, for when T3 refuses it. */
  instead?: ModelSelection;
  /** What the conversation loaded is no longer the room's folder: it starts over, with what was said in the room told again. */
  startsOver: boolean;
  /** Called once T3 took the message. */
  sent?: () => Promise<unknown>;
  /** Called once the message is no longer on its way, taken or not: until then the copy it names stays. */
  over?: () => void;
};

export function createRoomFolders({
  rooms,
  enabled,
  isolated,
  alone,
  refuse,
  here,
  modelOf,
  projectOf,
  rpc,
  exclusive,
  made = () => {},
  forget,
  threads,
  tasks,
  startsFresh,
  now = Date.now,
  log = () => {},
}: {
  rooms: RoomsStore;
  enabled: () => Promise<boolean>;
  /** "Isolate bots" is on. */
  isolated: () => boolean;
  /** Nobody but the server's owner reads the room. */
  alone: (room: Room) => Promise<boolean>;
  /** Why the folder can't be a room's, or null: what no bot can be made of, and the folder of one that was. */
  refuse: (folder: string) => Promise<FolderRefusal | null>;
  /** The bot's conversations are on this computer. */
  here: (slug: string) => Promise<boolean>;
  /** The bot's own model, for a member that has no conversation yet. */
  modelOf: (slug: string) => Promise<unknown>;
  /** The bot's project in T3, where an account can be switched off by its id. */
  projectOf: (slug: string) => Promise<string | null>;
  /** This computer's T3. */
  rpc: () => Promise<Rpc>;
  /** Isolation's queue: it writes the same accounts. */
  exclusive: <T>(change: () => Promise<T>) => Promise<T>;
  /** T3 has an account it didn't have: what holds each bot to its organization's accounts looks again. */
  made?: () => void;
  /** Isolation had wrapped a copy that is gone. */
  forget: (instanceId: string) => Promise<void>;
  /** Every conversation this computer's T3 has, the archived and the helpers' too. */
  threads: () => Promise<Thread[]>;
  /** Every routine it has, asked now. */
  tasks: () => Promise<(BoundTask & OnAccount)[]>;
  /** T3 opens a new context in a conversation when asked. */
  startsFresh: () => Promise<boolean>;
  now?: () => number;
  log?: (line: string) => void;
}) {
  async function onDisk(folder: string): Promise<Problem | null> {
    try {
      if (!(await fs.stat(folder)).isDirectory()) return problem("not-folder");
      await fs.access(folder, constants.R_OK | constants.X_OK);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return problem(code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable");
    }
    const refused = await refuse(folder);
    if (!refused) return null;
    if (refused.why === "unreadable") return problem("unreadable");
    if (refused.why === "bot") return { reason: "bot", message: tr("roomFolder.why.bot", { bot: refused.bot }) };
    return { reason: "refused", message: tr(`roomFolder.refused.${refused.why}`) };
  }
  async function whyNot(room: Room, folder: string): Promise<Problem | null> {
    if (!(await enabled())) return problem("off");
    if (!(await alone(room))) return problem("people");
    if (isolated()) return problem("isolated");
    return onDisk(folder);
  }
  /** A topic works in its room's folder. As the room is now: a turn that is going may have begun before a change. */
  const channelOf = (room: Room) => rooms.get(room.parentId ?? room.id);
  async function usable(room: Room): Promise<string | null> {
    const channel = await channelOf(room);
    return channel?.folder && !(await whyNot(channel, channel.folder)) ? channel.folder : null;
  }

  function cantLoad(
    settings: T3Settings,
    id: string,
    folder: string,
    projectId: string | null,
  ): RoomFolderMemberReason | null {
    const accounts = settings.providerInstances ?? {};
    if (!onClaude(accounts, id)) return "provider";
    const off = projectId && settings.projectSettingsOverrides?.[projectId]?.providerInstances?.[id]?.enabled === false;
    return off || copyId(id, folder).length > MAX_ID || !copyOf(accounts[id], folder) ? "account" : null;
  }

  /** The copies named by messages on their way; one that is over stays for `tidy`'s next look, as T3 may not show it yet. */
  const going = new Set<{ copy: string; over: boolean }>();
  /** The copies nothing used when `tidy` last looked. */
  let unused = new Set<string>();

  /** The account's copy with the folder, made or brought up to date, and held for a message; null when it can't have one. */
  const copyFor = (slug: string, account: string, folder: string): Promise<{ id: string; over: () => void } | null> =>
    exclusive(async () => {
      if (isolated()) return null; // turned on since the folder was looked at
      const t3 = await rpc();
      const settings = await settingsOf(t3);
      if (cantLoad(settings, account, folder, await projectOf(slug))) return null;
      const instanceId = copyId(account, folder);
      const instance = copyOf(settings.providerInstances?.[account], folder)!;
      const was = settings.providerInstances?.[instanceId];
      if (!isDeepStrictEqual(was, instance)) await mutate(t3, { operation: "upsert", instanceId, instance });
      if (!was) made();
      const message = { copy: instanceId, over: false };
      going.add(message);
      return { id: instanceId, over: () => void (message.over = true) };
    });

  /**
   * Before a member's message. Null: no folder now nor before, and the message goes as it always did. `moves`: the model it changes to with
   * this message. Nothing that fails here stops the bot, which answers on its own account, but for one case: its conversation has a folder
   * that isn't the room's any more, and T3 doesn't say which account to take it back to.
   */
  async function turn(room: Room, member: RoomMember, moves?: unknown): Promise<FolderTurn | null> {
    let unsure = false;
    const folder = await usable(room).catch((error: Error) => {
      log(`[rooms] ${room.name}: its folder can't be checked: ${error.message}`);
      unsure = true;
      return null;
    });
    const had = member.folder && member.folder.threadId === member.threadId ? member.folder.path : null;
    if (!folder && !had) return null;
    const changed = !unsure && !!had && had !== folder;
    const keep = (loaded: string | null) =>
      rooms.setMember(room.id, member.slug, {
        folder: loaded === null ? null : { threadId: member.threadId!, path: loaded },
      });
    // A T3 that can't start one over only stops loading the folder: what was read of it stays in that conversation.
    const startsOver = changed && (await startsFresh().catch(() => false));
    const without = { startsOver, ...(changed ? { sent: () => keep(null) } : {}) };
    if (!(await here(member.slug).catch(() => !!had))) return { folder: null, ...without };
    const told = { folder, reads: folder ? await leftToRead(folder) : [] };
    const given = parseModelSelection(moves);
    let copy: Awaited<ReturnType<typeof copyFor>> = null;
    try {
      const seen = await (await rpc()).call("orchestration.getThreadProjection", { threadId: member.threadId }, CALL);
      const on = seen?.thread?.modelSelection?.instanceId;
      const model = given ?? parseModelSelection(seen?.thread?.modelSelection);
      if (!model) throw new Error("T3 didn't say its model");
      if (folder) {
        const making = copyFor(member.slug, model.instanceId, folder);
        // Isolation's queue may be waiting for a bot's, which this message holds.
        copy = await withTimeout(making, 20_000, "T3 timed out").catch((error: Error) => {
          void making.then(
            (late) => late?.over(),
            () => {},
          );
          log(`[rooms] ${room.name}: ${member.slug} answers without the project's rules: ${error.message}`);
          return null;
        });
      }
      if (!copy) return { ...told, ...(isFolderCopy(on) ? { selection: model } : {}), ...without };
      // Before the message goes, so a stop in between never leaves a folder in a conversation that nothing says it has.
      if (!had) await keep(folder);
      return {
        ...told,
        startsOver,
        instead: model,
        ...(on === copy.id && !moves ? {} : { selection: { ...model, instanceId: copy.id } }),
        ...(changed ? { sent: () => keep(folder) } : {}),
        over: copy.over,
      };
    } catch (error) {
      copy?.over();
      log(`[rooms] ${room.name}: ${member.slug} answers without the project's rules: ${(error as Error).message}`);
      if (!had || had === folder) return { ...told, startsOver: false };
      if (!given) throw new Error(tr("roomFolder.notSent"), { cause: error });
      return { ...told, selection: given, ...without };
    }
  }

  /**
   * Sends back to its account what is on a copy and isn't a room's: a routine made in one, a conversation it opened, one whose bot left
   * or whose room has another folder now. T3 refuses it for a conversation that is answering, which waits for the next time. Then it
   * takes out the copies no room, conversation or message uses, once two looks in a row say so. For `exclusive`, or a caller already in it.
   */
  async function tidy() {
    const t3 = await rpc();
    const accounts = (await settingsOf(t3)).providerInstances ?? {};
    const copies = Object.keys(accounts).filter(isFolderCopy);
    const before = unused;
    unused = new Set();
    const busy = new Set([...going].map(({ copy }) => copy));
    for (const message of going) if (message.over) going.delete(message);
    if (!copies.length) return;
    const stay = new Set<string>();
    for (const { id, modelSelection } of await tasks()) {
      if (!isFolderCopy(modelSelection?.instanceId)) continue;
      // As it is this moment: it may have been changed, switched off or deleted since the list was read.
      const task = (await tasks()).find((one) => one.id === id);
      const on = task?.modelSelection?.instanceId;
      if (!task || !isFolderCopy(on)) continue;
      const back = { modelSelection: { ...task.modelSelection, instanceId: accountOf(on!) } };
      const saved = { ...routineSave(task, back), threadId: task.threadId ?? null };
      await t3.call("scheduledTasks.upsert", saved, CALL).catch(() => stay.add(on!));
    }
    // Read before the rooms, so one a room has just made isn't taken for a stranger.
    const all = await threads();
    const byId = new Map(all.map((thread) => [thread.id, thread]));
    const list = await rooms.list();
    const folderOf = new Map<string, string>();
    for (const room of list)
      if (room.folder && !(await whyNot(room, room.folder))) folderOf.set(room.id, folderMark(room.folder));
    const members = new Map<string, string>();
    for (const room of list) {
      const mark = folderOf.get(room.parentId ?? room.id);
      if (mark) for (const { threadId } of room.members) if (threadId) members.set(threadId, mark);
    }
    /** The folder of the room a conversation is of: a member's, or a helper's of one. */
    const roomsFolder = (thread: Thread) => {
      const seen = new Set<string>();
      for (let at: Thread | undefined = thread; at && !seen.has(at.id);) {
        if (members.has(at.id)) return members.get(at.id);
        seen.add(at.id);
        at = at.lineage?.relationshipToParent === "subagent" ? byId.get(at.lineage.parentThreadId ?? "") : undefined;
      }
    };
    for (const thread of all) {
      const on = thread.modelSelection?.instanceId;
      if (isLive(thread)) for (const id of [on, ...(thread.providerInstanceHistory ?? copies)]) if (id) busy.add(id);
      if (!isFolderCopy(on) || roomsFolder(thread) === on!.slice(-8)) continue;
      const modelSelection = { ...thread.modelSelection, instanceId: accountOf(on!) };
      await t3
        .dispatch({ type: "thread.model-selection.set", threadId: thread.id, modelSelection }, CALL)
        .catch(() => stay.add(on!));
    }
    const used = new Set(folderOf.values());
    for (const instanceId of copies) {
      // No conversation can go back to an account that is gone, nor any new message be sent on its copy.
      const orphan = !onClaude(accounts, accountOf(instanceId));
      if (busy.has(instanceId) || (!orphan && (stay.has(instanceId) || used.has(instanceId.slice(-8))))) continue;
      if (!orphan && !before.has(instanceId)) {
        unused.add(instanceId);
        continue;
      }
      await mutate(t3, { operation: "remove", instanceId });
      await forget(instanceId);
    }
  }

  let known: { at: number; settings: T3Settings } | null = null;
  /** For the room's view, which is read often. */
  async function settingsNow() {
    if (!known || now() - known.at > ACCOUNTS_FRESH_MS)
      known = { at: now(), settings: await settingsOf(await rpc()).catch(() => known?.settings ?? {}) };
    return known.settings;
  }

  return {
    turn,
    tidy,
    usable,
    /** Why a room with no folder can't be given any now: who reads it, or isolation. Null: it can, or the switch is off. */
    async notNow(room: Room): Promise<RoomFolderReason | null> {
      if (room.parentId || room.folder || !(await enabled())) return null;
      return !(await alone(room)) ? "people" : isolated() ? "isolated" : null;
    },
    async view(room: Room): Promise<RoomFolderView | null> {
      const channel = await channelOf(room);
      if (!channel?.folder) return null;
      const folder = channel.folder;
      const not = await whyNot(channel, folder).catch(() => problem("unreadable"));
      const settings = await settingsNow().catch((): T3Settings => ({}));
      const members = await Promise.all(
        room.members.map(async (member) => {
          const model = [member.model, room.settings.model, await modelOf(member.slug)]
            .map(parseModelSelection)
            .find(Boolean);
          const reason = (await here(member.slug))
            ? cantLoad(settings, model?.instanceId ?? CLAUDE, folder, await projectOf(member.slug))
            : "computer";
          return { slug: member.slug, loads: !not && !reason, ...(reason ? { reason } : {}) };
        }),
      );
      return { path: folder, usable: !not, ...not, members };
    },
    /** Gives the room a folder, or takes it away (`null`). The caller has checked that it is the server's owner who asks. */
    async set(room: Room, given: unknown): Promise<Room> {
      if (room.parentId) throw Object.assign(new RoomsError(tr("roomFolder.topic")), { code: "topic" });
      const folder = given === null ? null : validateFolder(given);
      const not = folder && (await whyNot(room, folder));
      if (not) throw Object.assign(new RoomsError(not.message, 409), { code: not.reason });
      return rooms.setFolder(room.id, folder);
    },
  };
}

export type RoomFolders = ReturnType<typeof createRoomFolders>;
