// One project folder for a room's bots (beta, `roomFolder`). While a conversation of the room answers, Claude loads the folder's
// CLAUDE.md and skills and may read and write its files; the bot's own folder stays where it works.
//
// Claude does that only when it is started with `--add-dir <folder>` and CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1, and T3 takes
// arguments and variables per account (provider instance), not per conversation. So each Claude account a member runs on gets a copy with
// those two added (`copyOf`), and the room's messages name the copy. T3 starts the conversation again on it with all that was said (both
// have the same Claude folder), and a helper it starts is born on it. No other conversation names a copy, and the account copied is never
// written to: whatever goes wrong here, the other conversations start as before.
//
// A copy stays while a conversation is on it, since T3 refuses a message to an account that is gone. Nothing is kept of them on disk:
// their id says the folder and the account, and T3's own settings are the list.
import { createHash } from "node:crypto";
import { promises as fs, constants } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accountOf, isFolderCopy, parseModelSelection, type ModelSelection } from "../shared/model.mts";
import type { RoomFolderMemberReason, RoomFolderReason, RoomFolderView } from "../shared/room-folder.mts";
import { tr } from "./owner-language.mts";
import { withTimeout } from "./timeout.mts";
import { RoomsError, validateFolder, type Room, type RoomMember, type RoomsStore } from "./rooms.mts";

type Rpc = {
  call(tag: string, payload: object, options?: { timeoutMs?: number }): Promise<any>;
  dispatch(command: object, options?: { timeoutMs?: number }): Promise<unknown>;
};
type Variable = { name?: unknown; value?: unknown; sensitive?: boolean; valueRedacted?: boolean };
type Account = { driver?: string; displayName?: string; config?: Record<string, any>; environment?: Variable[] };
type OnAccount = { id: string; modelSelection?: { instanceId?: string } | null };

const CLAUDE = "claudeAgent";
const LOADS_CLAUDE_MD = "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD";
/** T3's own limit for an account's id. */
const MAX_ID = 64;
const CALL = { timeoutMs: 15_000 };
const ACCOUNTS_FRESH_MS = 30_000;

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
      ...environment.filter((variable) => variable.name !== LOADS_CLAUDE_MD),
      { name: LOADS_CLAUDE_MD, value: "1", sensitive: false },
    ],
  };
}

type Problem = { reason: RoomFolderReason; message: string };
const problem = (reason: Exclude<RoomFolderReason, "refused">): Problem => ({
  reason,
  message: tr(`roomFolder.why.${reason}`),
});

const accountsOf = async (t3: Rpc): Promise<Record<string, Account>> =>
  (await t3.call("server.getSettings", {}, CALL))?.providerInstances ?? {};
const mutate = (t3: Rpc, providerInstanceMutation: object) =>
  t3.call("server.updateSettings", { patch: {}, providerInstanceMutation }, CALL);

export type FolderTurn = {
  /** The folder the member's prompt names; null: none, or one it can't reach. */
  folder: string | null;
  /** The account and model its message goes on, when not the one its conversation is on. */
  selection?: ModelSelection;
  /** What it goes on when T3 refuses the copy: the account it is of. */
  instead?: ModelSelection;
  /** What the conversation loaded is no longer the room's folder: it starts over, with what was said in the room told again. */
  startsOver: boolean;
  /** Called once T3 took the message. */
  sent?: () => Promise<unknown>;
};

export function createRoomFolders({
  rooms,
  enabled,
  isolated,
  alone,
  refuse,
  here,
  modelOf,
  rpc,
  exclusive,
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
  /** Why a bot couldn't be made of the folder either, or null (the gateway's `adoptionRefusal`). */
  refuse: (folder: string) => Promise<string | null>;
  /** The bot's conversations are on this computer. */
  here: (slug: string) => Promise<boolean>;
  /** The bot's own model, for a member that has no conversation yet. */
  modelOf: (slug: string) => Promise<unknown>;
  /** This computer's T3. */
  rpc: () => Promise<Rpc>;
  /** Isolation's queue: it writes the same accounts. */
  exclusive: <T>(change: () => Promise<T>) => Promise<T>;
  /** Isolation had wrapped a copy that is gone. */
  forget: (instanceId: string) => Promise<void>;
  /** Every conversation this computer's T3 has, the archived and the helpers' too. */
  threads: () => Promise<OnAccount[]>;
  /** Every routine it has. */
  tasks: () => Promise<(OnAccount & { threadId?: string | null })[]>;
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
    const message = await refuse(folder);
    return message ? { reason: "refused", message } : null;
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

  /** T3 has the first Claude account before it is written out. */
  const onClaude = (accounts: Record<string, Account>, id: string) =>
    accounts[id] ? accounts[id].driver === CLAUDE : id === CLAUDE;
  function cantLoad(accounts: Record<string, Account>, id: string, folder: string): RoomFolderMemberReason | null {
    if (!onClaude(accounts, id)) return "provider";
    return copyId(id, folder).length > MAX_ID || !copyOf(accounts[id], folder) ? "account" : null;
  }

  /** The account's copy with the folder, made or brought up to date; null when it can't have one. */
  const copyFor = (account: string, folder: string): Promise<string | null> =>
    exclusive(async () => {
      if (isolated()) return null; // turned on since the folder was looked at
      const t3 = await rpc();
      const accounts = await accountsOf(t3);
      if (cantLoad(accounts, account, folder)) return null;
      const instanceId = copyId(account, folder);
      const instance = copyOf(accounts[account], folder)!;
      if (!isDeepStrictEqual(accounts[instanceId], instance))
        await mutate(t3, { operation: "upsert", instanceId, instance });
      return instanceId;
    });

  /**
   * Before a member's message. Null: no folder now nor before, and the message goes as it always did. `moves`: the model it changes to with
   * this message. Nothing that fails here stops the bot: it answers on its own account.
   */
  async function turn(room: Room, member: RoomMember, moves?: unknown): Promise<FolderTurn | null> {
    const folder = await usable(room).catch((error: Error) => {
      log(`[rooms] ${room.name}: its folder can't be checked: ${error.message}`);
      return null;
    });
    const had = member.folder && member.folder.threadId === member.threadId ? member.folder.path : null;
    if (!folder && !had) return null;
    const changed = !!had && had !== folder;
    const keep = (loaded: string | null) =>
      rooms.setMember(room.id, member.slug, {
        folder: loaded === null ? null : { threadId: member.threadId!, path: loaded },
      });
    // A T3 that can't start one over only stops loading the folder: what was read of it stays in that conversation.
    const startsOver = changed && (await startsFresh().catch(() => false));
    const without = { startsOver, ...(changed ? { sent: () => keep(null) } : {}) };
    if (!(await here(member.slug).catch(() => false))) return { folder: null, ...without };
    try {
      const seen = await (await rpc()).call("orchestration.getThreadProjection", { threadId: member.threadId }, CALL);
      const on = seen?.thread?.modelSelection?.instanceId;
      const model = parseModelSelection(moves) ?? parseModelSelection(seen?.thread?.modelSelection);
      const copy =
        model &&
        folder &&
        // Isolation's queue may be waiting for a bot's, which this message holds.
        (await withTimeout(copyFor(model.instanceId, folder), 20_000, "T3 timed out").catch((error: Error) => {
          log(`[rooms] ${room.name}: ${member.slug} answers without the project's rules: ${error.message}`);
          return null;
        }));
      if (!copy) return { folder, ...(model && isFolderCopy(on) ? { selection: model } : {}), ...without };
      // Before the message goes, so a stop in between never leaves a folder in a conversation that nothing says it has.
      if (!had) await keep(folder);
      return {
        folder,
        startsOver,
        instead: model,
        ...(on === copy && !moves ? {} : { selection: { ...model, instanceId: copy } }),
        ...(changed ? { sent: () => keep(folder) } : {}),
      };
    } catch (error) {
      log(`[rooms] ${room.name}: ${member.slug} answers without the project's rules: ${(error as Error).message}`);
      return { folder, startsOver: false };
    }
  }

  /**
   * Takes out the copies no room uses, once no conversation is on them. The idle ones go back to the account they came from; T3 refuses a
   * busy one, which waits for the next time. A routine made in a room was born on a copy too, and never stays on it: its conversations
   * aren't the room's. For `exclusive`, or a caller already in it.
   */
  async function tidy() {
    const t3 = await rpc();
    const copies = Object.keys(await accountsOf(t3)).filter(isFolderCopy);
    if (!copies.length) return;
    const strays = new Set<string>();
    for (const task of await tasks()) {
      const on = task.modelSelection?.instanceId;
      if (!isFolderCopy(on)) continue;
      const modelSelection = { ...task.modelSelection, instanceId: accountOf(on!) };
      await t3
        .call("scheduledTasks.upsert", { ...task, threadId: task.threadId ?? null, modelSelection }, CALL)
        .catch(() => strays.add(on!));
    }
    const used = new Set<string>();
    for (const room of await rooms.list()) {
      const folder = room.folder && (await usable(room));
      if (folder) used.add(folderMark(folder));
    }
    const left = copies.filter((id) => !used.has(id.slice(-8)));
    if (!left.length) return;
    for (const thread of await threads()) {
      const on = thread.modelSelection?.instanceId;
      if (!on || !left.includes(on)) continue;
      const modelSelection = { ...thread.modelSelection, instanceId: accountOf(on) };
      await t3
        .dispatch({ type: "thread.model-selection.set", threadId: thread.id, modelSelection }, CALL)
        .catch(() => strays.add(on));
    }
    for (const instanceId of left.filter((id) => !strays.has(id))) {
      await mutate(t3, { operation: "remove", instanceId });
      await forget(instanceId);
    }
  }

  let known: { at: number; accounts: Record<string, Account> } | null = null;
  /** For the room's view, which is read often. */
  async function accountsNow() {
    if (!known || now() - known.at > ACCOUNTS_FRESH_MS)
      known = { at: now(), accounts: await accountsOf(await rpc()).catch(() => known?.accounts ?? {}) };
    return known.accounts;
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
      const not = await whyNot(channel, folder);
      const accounts = await accountsNow().catch((): Record<string, Account> => ({}));
      const members = await Promise.all(
        room.members.map(async (member) => {
          const model = [member.model, room.settings.model, await modelOf(member.slug)]
            .map(parseModelSelection)
            .find(Boolean);
          const reason = (await here(member.slug))
            ? cantLoad(accounts, model?.instanceId ?? CLAUDE, folder)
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
