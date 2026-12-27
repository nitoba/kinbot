// "Move to an organization" for a profile (beta) (#306, organizations stage 1): a profile has its own gateway, bots, rooms, Vault
// and T3 Code environment; moving it makes a new organization with the profile's name and brings what can be brought into this
// gateway, under that organization. Nothing of the profile is deleted or written: its folder is only read, its gateway is stopped
// (archived, so it can be restored), and its T3 Code environment is the person's own process, left as it is.
//
// What comes: each bot's folder (instructions, memory, library, skills, its git history), its avatar and look, which Vault items
// it may use, the rooms (members, settings, guidance), the Vault items (sealed again with this install's key, in the new
// organization), the organization's shared memory and the bots' routines (paused, as an imported bot's are). What doesn't: the
// conversations (they live in the profile's T3 Code, and stay there), a bot's model, access level and approval rules (they
// start as a new bot's do, on the new organization's AI account), and a bot made from a project of the person's own.
//
// Safe to cut anywhere: every step looks at what is there and does only what is missing; a record of the move (the journal, in
// the keys' folder, which no bot can write) says what was planned and what is done. A bot's folder is built beside its place and
// renamed in at once, after its row in the registry, so no one sees it half made or in no organization. A move that stopped is
// finished with `resume`, or taken back with `undo` while the profile exists: the copies go (bots to the trash), the profile is
// restored, and nothing it held was ever changed.
import { randomBytes } from "node:crypto";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { withoutHome } from "./bot-homes.mts";
import { withoutTrusted } from "./bot-settings.mts";
import type { ArchivedRoutine } from "./bot-archive-routines.mts";
import {
  newOrganizationId,
  organizationName,
  OrganizationError,
  type OrganizationsStore,
} from "./organizations-store.mts";
import type { Profile } from "./profiles.mts";
import { copyBotFolder, spaceFor, type CopyBudget } from "./profile-move-copy.mts";
import {
  folderSize,
  profilePlaces,
  readProfileBots,
  readProfileGrants,
  readProfileRooms,
  readProfileSharedMemory,
  readProfileVault,
  type ProfileBot,
} from "./profile-move-read.mts";
import { replaceFile } from "./safe-write.mts";
import { MAX_NAME, MIN_MEMBERS, type CreateRoomInput, type Room } from "./rooms.mts";
import { orgSharedMemoryFile } from "./shared-memory-places.mts";
import type { VaultItem } from "./vault.mts";
import type { VaultGrant } from "./vault-access.mts";
import {
  MOVE_STEPS,
  type MoveBlocker,
  type MoveNote,
  type MovePreview,
  type MoveStep,
  type MoveView,
} from "../shared/profile-move.mts";

export { MOVE_STEPS, type MoveBlocker, type MoveNote, type MovePreview, type MoveStep, type MoveView };

// ---------- what the move says ----------

type BotEntry = { old: string; slug: string; name: string; state: "planned" | "copied"; granted: boolean };
type RoomEntry = { old: string; id: string; name: string; state: "planned" | "made" };
type RoutineEntry = { bot: string; routine: ArchivedRoutine; done: boolean };

export type MoveJournal = {
  version: 1;
  profile: { id: string; name: string };
  /** `pending`: the id the organization is made with, written down before it is made, so a resumed move finds it by that. */
  org: { id: string | null; name: string; pending?: string };
  startedAt: string;
  finishedAt: string | null;
  state: "running" | "failed" | "done" | "undone";
  step: MoveStep;
  error: string | null;
  profileWasArchived: boolean;
  planned: boolean;
  bots: BotEntry[];
  rooms: RoomEntry[];
  vault: { ids: string[]; done: boolean };
  /** The Vault items each new bot may use (by its new slug), taken from the profile's lists. */
  grants: Record<string, VaultGrant>;
  memory: boolean;
  routines: { read: boolean; unreadable: boolean; items: RoutineEntry[] };
  notes: MoveNote[];
};

/** A finished move can still owe routines: they wait for the organization's AI account. */
const hasPending = (journal: MoveJournal) =>
  journal.state === "done" && journal.routines.items.some((item) => !item.done);

export class MoveError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "MoveError";
    this.status = status;
  }
}

// ---------- what the gateway gives the move ----------

export type MoveDeps = {
  /** The default profile's data folder (`profiles/` is in it) and the user's home (for the keys' folders). */
  home: string;
  osHome: string;
  primaryPort: number;
  /** This gateway's bots' folder and `.botapp`. */
  botsRoot: string;
  appDir: string;
  /** Where the records of moves are: the keys' folder, which no bot can write. */
  journalDir: string;
  beforeWrite?: () => void;
  profiles: () => Profile[];
  store: () => OrganizationsStore | null;
  /** Places what has no organization yet in the first one, while it is the only one (a second organization is made after). */
  beforeCreate: () => Promise<void>;
  /** Archives the profile and returns when its gateway is gone; and the reverse. */
  stopProfile: (id: string) => Promise<void>;
  startProfile: (id: string) => Promise<void>;
  profileRunning: (profile: Profile) => Promise<boolean>;
  bots: {
    /** Every slug a bot has here, a folder or an adopted project's. */
    taken: () => Promise<ReadonlySet<string>>;
    /** What a new bot starts with: no Vault items, no apps (`startsWithNothing`). */
    prepare: (slug: string) => Promise<void>;
    remove: (slug: string) => Promise<unknown>;
    /** The managed files of every bot are written again, and the provisioner is asked to start the new ones. */
    refresh: () => Promise<void>;
    /** The bot as the app sees it, once the provisioner made its project and conversation. */
    get: (slug: string) => Promise<{ projectId: string | null; mainThreadId: string | null } | null>;
  };
  vault: {
    ids: () => Promise<readonly string[]>;
    /** Adds the items whose ids aren't there, calling `place` with their ids first. Returns the ids it added. */
    adopt: (items: VaultItem[], place: (ids: readonly string[]) => void) => Promise<string[]>;
    remove: (id: string) => Promise<unknown>;
  };
  access: { set: (slug: string, grant: VaultGrant) => Promise<unknown> };
  /** ("Acesso fino") The moved logins that asked before each use in the profile ask here too. */
  carryVaultAsks?: (profileId: string, ids: readonly string[]) => Promise<void>;
  /** (custom roles) Whose words of a bot or a room these are (`person-marks.mts`), before they are here. */
  /** The profile's shared memory is at `file` now: what of it was checked there counts as checked here. */
  carryShared?: (profileId: string, file: string, body: string) => Promise<void>;
  carryWords?: (
    profileId: string,
    words: readonly { from: string; to: string; was: string; now: string }[],
  ) => Promise<void>;
  /** ("Acesso fino") What a bot might do in each app in the profile holds for the bot it becomes. */
  carryToolLevels?: (profileId: string, from: string, to: string) => Promise<void>;
  rooms: {
    list: () => Promise<Room[]>;
    get: (id: string) => Promise<Room | null>;
    create: (input: CreateRoomInput & { id: string }) => Promise<Room>;
    /** Deletes a room as the person's Delete does: its engine stopped, its member threads and its discussions gone. */
    delete: (id: string) => Promise<unknown>;
  };
  routines: {
    /** The profile's routines for each of its bots, or null when its T3 Code doesn't answer. */
    read: (
      profile: Profile,
      bots: readonly ProfileBot[],
    ) => Promise<{ byBot: Map<string, ArchivedRoutine[]>; skipped: string[] } | null>;
    /** One routine on a new bot, paused. Rejects with `waiting` when the bot or its organization isn't ready for one yet. */
    import: (slug: string, routine: ArchivedRoutine) => Promise<void>;
  };
  /** An organization was made or removed (the web reads the list again, and what each bot may use is worked out again). */
  changed: () => void;
  /** An organization was deleted: what is kept about it elsewhere goes too. */
  forgetOrganization: (id: string) => Promise<void>;
  /** Bytes free where the bots' folders are (`statfs`, unless a test says). */
  freeSpace?: (dir: string) => Promise<number>;
  now?: () => string;
  log?: (line: string) => void;
};

/** Thrown by `routines.import` while a routine can't be made yet (the bot has no conversation, or its organization no AI account). */
export class Waiting extends Error {}

const ID = /^[a-z][a-z0-9-]{0,31}$/u;
/**
 * Files a bot's folder holds that point at the profile's own gateway, or that its agent's settings start from: the new gateway
 * writes its own, as for a new bot (a running session of the profile's may have planted what it wanted in them).
 */
const NOT_COPIED = new Set([
  ".mcp.json",
  ".codex/config.toml",
  ".pi/mcp.json",
  ".bot/bot.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
]);
const MAX_COPY_ENTRIES = 500_000;

const nowIso = () => new Date().toISOString();

/** `base`, or `base-2`, `base-3`… the first not in `taken`. */
function freeName(base: string, taken: ReadonlySet<string>, cut = 63): string {
  let name = base.slice(0, cut);
  for (let n = 2; taken.has(name); n++) {
    const suffix = `-${n}`;
    name = base.slice(0, cut - suffix.length) + suffix;
  }
  return name;
}

export function createProfileMove(deps: MoveDeps) {
  const log = deps.log ?? (() => {});
  const stamp = deps.now ?? nowIso;
  let active: { id: string; done: Promise<void> } | null = null;
  /** Set at once by a call that is about to run something: a second click, a second tab, finds it taken. */
  let claimed = false;
  async function alone<T>(work: () => Promise<T>): Promise<T> {
    if (active || claimed) throw new MoveError("A profile is being moved. Wait for it to finish.");
    claimed = true;
    try {
      return await work();
    } finally {
      claimed = false;
    }
  }

  const journalFile = (id: string) => path.join(deps.journalDir, `${id}.json`);
  async function readJournal(id: string): Promise<MoveJournal | null> {
    let raw: string;
    try {
      raw = await fs.readFile(journalFile(id), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const parsed = JSON.parse(raw) as MoveJournal;
      if (parsed?.version !== 1 || parsed.profile?.id !== id) throw new Error("not a move record");
      return parsed;
    } catch {
      // Never start again over a record that can't be read: it may hold a move that made things.
      throw new MoveError(
        "The record of this profile's move can't be read, so it isn't moved or changed. Check the file.",
      );
    }
  }
  async function writeJournal(journal: MoveJournal) {
    deps.beforeWrite?.();
    await fs.mkdir(deps.journalDir, { recursive: true, mode: 0o700 });
    await replaceFile(journalFile(journal.profile.id), JSON.stringify(journal, null, 2) + "\n", 0o600);
  }

  function profileOf(id: string): Profile {
    if (!ID.test(id)) throw new MoveError("Profile not found.", 404);
    const profile = deps.profiles().find((candidate) => candidate.id === id);
    if (!profile) throw new MoveError("Profile not found.", 404);
    return profile;
  }

  // ---------- the preview: what would move, with nothing changed ----------

  type PlanOptions = {
    /** The move is under way: its own name, record and run aren't a reason to refuse it. */
    moving?: boolean;
    /** The new slug of each bot, as the record decided them. */
    slugs?: ReadonlyMap<string, string>;
    /** Ask the profile's T3 Code for its routines. */
    routines?: boolean;
    /** The record of an earlier move of this profile. */
    journal?: MoveJournal | null;
    /** Bots (by their slug in the profile) already copied: they take no more space. */
    copied?: ReadonlySet<string>;
  };

  /** What is in the profile, and what the move would do with it. */
  async function plan(profile: Profile, requestedName: unknown, options: PlanOptions = {}) {
    const { moving = false, journal = null } = options;
    const places = profilePlaces(deps.home, deps.osHome, profile.id);
    const blockers: MoveBlocker[] = [];
    const notes: MoveNote[] = [];
    const store = deps.store();
    if (!store) blockers.push("no-store");

    let orgName = profile.name;
    if (requestedName !== undefined && requestedName !== null && requestedName !== "") orgName = String(requestedName);
    try {
      orgName = organizationName(orgName);
    } catch (error) {
      blockers.push(String((error as Error).message).includes("at most") ? "name-long" : "name-empty");
    }
    if (store && !moving && !blockers.includes("name-long") && !blockers.includes("name-empty")) {
      if (store.nameTaken(orgName)) blockers.push("name-taken");
    }

    const { bots, skipped } = await readProfileBots(places);
    for (const bot of bots)
      if (existsSync(path.join(places.keysDir, "bot-memory", bot.slug, "state.json")))
        notes.push({ code: "own-memory", name: bot.name });
    const taken = new Set(await deps.bots.taken());
    const slugs = new Map<string, string>();
    for (const bot of bots) {
      const slug = options.slugs?.get(bot.slug) ?? freeName(bot.slug, taken);
      taken.add(slug);
      slugs.set(bot.slug, slug);
    }
    for (const skip of skipped) {
      if (skip.reason === "adopted") notes.push({ code: "adopted", name: skip.slug });
      else if (skip.reason === "other-machine") notes.push({ code: "other-machine", name: skip.name });
      else notes.push({ code: "unreadable-bot", name: skip.slug });
    }

    let rooms: Room[] = [];
    try {
      rooms = readProfileRooms(places);
    } catch {
      blockers.push("rooms-unreadable");
    }
    const mainRooms = await deps.rooms.list();
    const roomNames = new Set(mainRooms.map((room) => room.name.toLocaleLowerCase()));
    const roomPlan: Array<{ room: Room; becomes: string; members: Array<{ slug: string; name: string }> }> = [];
    let discussions = 0;
    for (const room of rooms) {
      if (room.parentId) {
        discussions += 1;
        continue;
      }
      const members = (room.members ?? [])
        .filter((member) => slugs.has(member.slug))
        .map((member) => ({
          slug: slugs.get(member.slug)!,
          name: bots.find((bot) => bot.slug === member.slug)?.name ?? member.name ?? member.slug,
        }));
      if (members.length < MIN_MEMBERS) {
        notes.push({
          code: "room-skipped",
          name: room.name,
          detail: (room.members ?? []).length >= MIN_MEMBERS ? "members" : "few",
        });
        continue;
      }
      let becomes = room.name;
      for (let n = 2; roomNames.has(becomes.toLocaleLowerCase()); n++) {
        const suffix = n === 2 ? ` (${orgName})` : ` (${orgName} ${n})`;
        becomes = room.name.slice(0, MAX_NAME - suffix.length) + suffix;
      }
      roomNames.add(becomes.toLocaleLowerCase());
      if (becomes !== room.name) notes.push({ code: "room-renamed", name: room.name, detail: becomes });
      roomPlan.push({ room, becomes, members });
    }
    if (discussions) notes.push({ code: "discussions", count: discussions });

    const vault = await readProfileVault(places);
    if ("problem" in vault) blockers.push(vault.problem === "key-missing" ? "vault-key" : "vault-unreadable");
    const vaultItems = "items" in vault ? vault.items : [];

    let size = { bytes: 0, files: 0, capped: false };
    let toCopy = 0;
    for (const bot of bots) {
      const one = folderSize(bot.dir);
      size = { bytes: size.bytes + one.bytes, files: size.files + one.files, capped: size.capped || one.capped };
      if (one.sparse) blockers.push("sparse");
      if (!options.copied?.has(bot.slug)) toCopy += one.bytes;
    }
    // The copies, and a margin the disk keeps (SPACE_MARGIN): the move also stops if it passes what is free.
    if (toCopy && toCopy > (await spaceFor(deps.botsRoot, deps.freeSpace).catch(() => Infinity)))
      blockers.push("space");

    const found = options.routines === false ? null : await deps.routines.read(profile, bots).catch(() => null);
    let routineCount: number | null = null;
    if (found) {
      routineCount = [...found.byBot.values()].reduce((sum, list) => sum + list.length, 0);
      if (routineCount) notes.push({ code: "routines-paused", count: routineCount });
      for (const reason of found.skipped) notes.push({ code: "routines-skipped", detail: reason });
    } else if (bots.length && options.routines !== false) notes.push({ code: "routines-unreadable" });

    if (bots.length) {
      notes.push({ code: "chats" });
      notes.push({ code: "model-reset" });
      notes.push({ code: "account" });
    }
    if (roomPlan.length) notes.push({ code: "room-history" });
    notes.push({ code: "old-environment" });

    if (!moving && journal?.state === "done") blockers.push("moved");
    if (!moving && (active || journal?.state === "running")) blockers.push("running");

    return {
      places,
      store,
      orgName,
      bots,
      slugs,
      roomPlan,
      vaultItems,
      grants: readProfileGrants(
        places,
        bots.map((bot) => bot.slug),
      ),
      sharedMemory: Boolean(readProfileSharedMemory(places)),
      routines: found,
      routineCount,
      size,
      notes,
      blockers: [...new Set(blockers)],
    };
  }

  async function preview(id: string, requestedName?: unknown): Promise<MovePreview> {
    const profile = profileOf(id);
    const journal = await readJournal(id);
    const found = await plan(profile, requestedName, { journal });
    return {
      profile: {
        id: profile.id,
        name: profile.name,
        running: await deps.profileRunning(profile),
        archived: Boolean(profile.archived),
      },
      organization: found.orgName,
      bots: found.bots.map((bot) => ({ name: bot.name, slug: bot.slug, becomes: found.slugs.get(bot.slug)! })),
      rooms: found.roomPlan.map((entry) => ({
        name: entry.room.name,
        becomes: entry.becomes,
        members: entry.members.length,
      })),
      vault: { items: found.vaultItems.length },
      sharedMemory: found.sharedMemory,
      routines: found.routineCount,
      size: found.size,
      notes: found.notes,
      blockers: found.blockers,
    };
  }

  // ---------- the move ----------

  const empty = (profile: Profile, name: string): MoveJournal => ({
    version: 1,
    profile: { id: profile.id, name: profile.name },
    org: { id: null, name },
    startedAt: stamp(),
    finishedAt: null,
    state: "running",
    step: "stop",
    error: null,
    profileWasArchived: Boolean(profile.archived),
    planned: false,
    bots: [],
    rooms: [],
    vault: { ids: [], done: false },
    grants: {},
    memory: false,
    routines: { read: false, unreadable: false, items: [] },
    notes: [],
  });

  function view(journal: MoveJournal): MoveView {
    const alive = active?.id === journal.profile.id;
    const profileThere = deps.profiles().some((candidate) => candidate.id === journal.profile.id);
    const routinesDone = journal.routines.items.filter((item) => item.done).length;
    return {
      profileId: journal.profile.id,
      profileName: journal.profile.name,
      state: journal.state === "running" && !alive ? "interrupted" : journal.state,
      step: journal.step,
      steps: MOVE_STEPS,
      organization: journal.org,
      error: journal.error,
      startedAt: journal.startedAt,
      finishedAt: journal.finishedAt,
      counts: {
        bots: { done: journal.bots.filter((bot) => bot.state === "copied").length, total: journal.bots.length },
        rooms: { done: journal.rooms.filter((room) => room.state === "made").length, total: journal.rooms.length },
        vault: { done: journal.vault.done ? journal.vault.ids.length : 0, total: journal.vault.ids.length },
        routines: { done: routinesDone, total: journal.routines.items.length },
      },
      notes: journal.notes,
      canResume: !alive && (journal.state === "failed" || journal.state === "running" || hasPending(journal)),
      canUndo: !alive && profileThere && journal.state !== "undone",
    };
  }

  /** Every profile's move that is on record and still holds (not taken back): the profiles' list says where each went. */
  async function listMoves(): Promise<MoveView[]> {
    let names: string[] = [];
    try {
      names = await fs.readdir(deps.journalDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const views: MoveView[] = [];
    for (const name of names.toSorted()) {
      const id = name.replace(/\.json$/u, "");
      if (id === name || !ID.test(id)) continue;
      const journal = await readJournal(id).catch(() => null);
      if (journal && journal.state !== "undone") views.push(view(journal));
    }
    return views;
  }

  async function status(id: string): Promise<{ move: MoveView | null; preview: MovePreview | null }> {
    profileOf(id);
    const journal = await readJournal(id);
    if (journal && journal.state !== "undone") return { move: view(journal), preview: null };
    return { move: journal ? view(journal) : null, preview: await preview(id) };
  }

  /** Starts the move in the background; the answer is where it stands. Progress is read with `status`. */
  const start = (id: string, body: { name?: unknown } = {}) => alone(() => starting(id, body));
  async function starting(id: string, body: { name?: unknown }): Promise<MoveView> {
    const profile = profileOf(id);
    const existing = await readJournal(id);
    if (existing && existing.state !== "undone") throw new MoveError("This profile has been moved already.");
    const found = await plan(profile, body.name, { journal: existing, routines: false });
    if (found.blockers.length) throw new MoveError("The profile can't be moved yet. Look at what the preview says.");
    await deps.beforeCreate().catch((error) => {
      throw new MoveError(error instanceof Error ? error.message : "The bots and rooms couldn't be placed first.", 503);
    });
    const journal = empty(profile, found.orgName);
    await writeJournal(journal);
    run(journal);
    return view(journal);
  }

  const resume = (id: string) => alone(() => resuming(id));
  async function resuming(id: string): Promise<MoveView> {
    profileOf(id);
    const journal = await readJournal(id);
    if (!journal || journal.state === "undone") throw new MoveError("This profile has no move to finish.", 404);
    if (journal.state === "done") {
      // Finished, with routines that waited for the organization's AI account: only they are tried again.
      if (!hasPending(journal)) throw new MoveError("This move is finished.");
      const bringing = hold(journal, () => bringRoutines(journal));
      await bringing;
      return view(journal);
    }
    journal.state = "running";
    journal.error = null;
    await writeJournal(journal);
    run(journal);
    return view(journal);
  }

  function run(journal: MoveJournal) {
    const done = execute(journal)
      .catch(async (error) => {
        journal.state = "failed";
        journal.error = error instanceof Error ? error.message : String(error);
        log(`[profile-move] ${journal.profile.id}: ${journal.error}`);
        await writeJournal(journal).catch(() => {});
      })
      .finally(() => {
        if (active?.done === done) active = null;
      });
    active = { id: journal.profile.id, done };
    return done;
  }

  async function step(journal: MoveJournal, name: MoveStep) {
    journal.step = name;
    await writeJournal(journal);
  }

  async function execute(journal: MoveJournal) {
    const profile = profileOf(journal.profile.id);
    const places = profilePlaces(deps.home, deps.osHome, profile.id);
    const store = deps.store();
    if (!store) throw new MoveError("The organizations can't be read right now. Try again in a minute.", 503);

    // 1. Nothing writes into the profile while it is read: its gateway is stopped (archived: restoring it starts it again).
    await step(journal, "stop");
    if (!profile.archived || (await deps.profileRunning(profile))) await deps.stopProfile(profile.id);
    if (await deps.profileRunning(profile)) throw new MoveError("The profile's gateway is still running. Try again.");

    // 2. What there is, decided once and written down: new slugs, room ids and the Vault items, so a resumed move agrees with itself.
    await step(journal, "read");
    const found = await plan(profile, journal.org.name, {
      moving: true,
      routines: !journal.planned,
      ...(journal.planned
        ? {
            slugs: new Map(journal.bots.map((bot) => [bot.old, bot.slug])),
            copied: new Set(journal.bots.filter((bot) => bot.state === "copied").map((bot) => bot.old)),
          }
        : {}),
    });
    if (found.blockers.length) throw new MoveError("The profile can't be moved yet. Look at what the preview says.");
    if (!journal.planned) {
      journal.bots = found.bots.map((bot) => ({
        old: bot.slug,
        slug: found.slugs.get(bot.slug)!,
        name: bot.name,
        state: "planned",
        granted: false,
      }));
      journal.rooms = found.roomPlan.map((entry) => ({
        old: entry.room.id,
        id: randomBytes(4).toString("hex"),
        name: entry.becomes,
        state: "planned",
      }));
      journal.vault = { ids: found.vaultItems.map((item) => item.id), done: false };
      const all = journal.vault.ids;
      for (const bot of found.bots) {
        const grant = found.grants.get(bot.slug) ?? [];
        journal.grants[found.slugs.get(bot.slug)!] =
          grant === "all" ? [...all] : grant.filter((id) => all.includes(id));
      }
      journal.notes = found.notes.filter(
        (note) =>
          note.code !== "routines-unreadable" && note.code !== "routines-paused" && note.code !== "routines-skipped",
      );
      if (found.routines) {
        journal.routines.read = true;
        for (const [oldSlug, routines] of found.routines.byBot)
          for (const routine of routines)
            journal.routines.items.push({ bot: found.slugs.get(oldSlug) ?? oldSlug, routine, done: false });
        if (journal.routines.items.length)
          journal.notes.push({ code: "routines-paused", count: journal.routines.items.length });
        for (const reason of found.routines.skipped) journal.notes.push({ code: "routines-skipped", detail: reason });
      } else if (found.bots.length) {
        journal.routines.unreadable = true;
        journal.notes.push({ code: "routines-unreadable" });
      }
      journal.planned = true;
      await writeJournal(journal);
    }

    // 3. The organization, with the profile's name. Its id is written down before it is made: a cut between making it and writing
    // it down finds it by that id, never by its name (one the person made meanwhile, with the same name, is theirs).
    await step(journal, "organization");
    if (!journal.org.id) {
      if (!journal.org.pending) {
        journal.org.pending = newOrganizationId();
        await writeJournal(journal);
      }
      const made = store.find(journal.org.pending) ?? store.create(journal.org.name, { id: journal.org.pending });
      journal.org.id = made.id;
      await writeJournal(journal);
      deps.changed();
    }
    const orgId = journal.org.id;
    if (!store.find(orgId))
      throw new MoveError("The organization made for this move is gone. Take the move back, then try again.");

    // 4. The bots: each folder is built beside its place, its row is written, and then it is renamed in at once. The copies stop
    // when they pass the disk's free space less a margin (a file may grow while it is copied).
    await step(journal, "bots");
    const sources = new Map(found.bots.map((bot) => [bot.slug, bot]));
    const budget: CopyBudget = { left: await spaceFor(deps.botsRoot, deps.freeSpace) };
    for (const entry of journal.bots) {
      if (entry.state === "copied") continue;
      const source = sources.get(entry.old);
      if (!source) throw new MoveError(`The bot ${entry.old} is no longer in the profile.`);
      const target = path.join(deps.botsRoot, entry.slug);
      const placed = store.placements().bots[entry.slug] === orgId;
      if (existsSync(target)) {
        if (!placed)
          throw new MoveError(
            `A bot called ${entry.slug} was made here since the move began. Take the move back, then try again.`,
          );
        entry.state = "copied";
        await writeJournal(journal);
        continue;
      }
      await deps.bots.prepare(entry.slug);
      await removeHalfMade(entry.slug);
      const building = path.join(deps.botsRoot, `.moving-${entry.slug}-${randomBytes(4).toString("hex")}`);
      try {
        const links = await copyBotFolder(source.dir, building, {
          notCopied: NOT_COPIED,
          budget,
          maxEntries: MAX_COPY_ENTRIES,
        });
        if (links) journal.notes.push({ code: "links", name: entry.name, count: links });
        await fs.mkdir(path.join(building, ".bot"), { recursive: true });
        await fs.writeFile(path.join(building, ".bot", "bot.json"), JSON.stringify(botFile(source), null, 2) + "\n", {
          mode: 0o600,
        });
        store.placeBot(entry.slug, orgId, { fresh: true });
        // Before the bot is here: it never works with more than it had.
        await deps.carryToolLevels?.(journal.profile.id, entry.old, entry.slug);
        await deps.carryWords?.(
          journal.profile.id,
          (["name", "label"] as const).map((what) => ({
            from: `bot:${entry.old}:${what}`,
            to: `bot:${entry.slug}:${what}`,
            was: source[what],
            now: source[what],
          })),
        );
        await fs.rename(building, target);
      } catch (error) {
        await fs.rm(building, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      entry.state = "copied";
      await writeJournal(journal);
    }

    // 5. The Vault items, in the new organization before they are saved; then which of them each bot may use.
    await step(journal, "vault");
    if (!journal.vault.done) {
      if (found.vaultItems.length) {
        const wanted = new Set(journal.vault.ids);
        const items = found.vaultItems.filter((item) => wanted.has(item.id));
        const present = new Set(await deps.vault.ids());
        for (const item of items)
          if (present.has(item.id) && store.vaultItemOrganization(item.id) !== orgId)
            throw new MoveError("A Vault item of the profile has the same id as one here. Nothing was changed.");
        // Before the items are here: none of them is ever usable without the switch it had.
        await deps.carryVaultAsks?.(
          journal.profile.id,
          items.map((item) => item.id),
        );
        await deps.vault.adopt(items, (ids) => {
          for (const id of ids) store.placeVaultItem(id, orgId);
        });
      }
      journal.vault.done = true;
      await writeJournal(journal);
    }
    for (const entry of journal.bots) {
      if (entry.granted) continue;
      await deps.access.set(entry.slug, journal.grants[entry.slug] ?? []);
      entry.granted = true;
      await writeJournal(journal);
    }

    // 6. The rooms, in the new organization before they are made (every member is in it).
    await step(journal, "rooms");
    const roomSources = new Map(found.roomPlan.map((entry) => [entry.room.id, entry]));
    for (const entry of journal.rooms) {
      if (entry.state === "made") continue;
      if (await deps.rooms.get(entry.id)) {
        entry.state = "made";
        await writeJournal(journal);
        continue;
      }
      const source = roomSources.get(entry.old);
      if (!source) throw new MoveError(`The room ${entry.name} is no longer in the profile.`);
      store.placeRoom(entry.id, orgId);
      await deps.carryWords?.(
        journal.profile.id,
        (["name", "description", "guidance"] as const).map((what) => ({
          from: `room:${entry.old}:${what}`,
          to: `room:${entry.id}:${what}`,
          was: source.room[what] ?? "",
          // The name may have more to it here, as one of its own was taken.
          now: what === "name" ? entry.name : (source.room[what] ?? ""),
        })),
      );
      await deps.rooms.create(roomInput(source.room, entry, source.members, journal));
      entry.state = "made";
      await writeJournal(journal);
    }

    // 7. The organization's shared memory.
    await step(journal, "memory");
    if (!journal.memory) {
      const body = readProfileSharedMemory(places);
      if (body) {
        const file = orgSharedMemoryFile(deps.appDir, orgId);
        await fs.mkdir(path.dirname(file), { recursive: true });
        if (!existsSync(file)) await replaceFile(file, body, 0o644);
        // Not when somebody wrote one here meanwhile: that one has its own.
        if (readFileSync(file, "utf8") === body) await deps.carryShared?.(journal.profile.id, file, body);
      }
      journal.memory = true;
      await writeJournal(journal);
    }

    // 8. The bots are started by the provisioner; their routines wait until a bot has its conversation and its organization an AI account.
    await step(journal, "routines");
    await deps.bots.refresh().catch((error) => log(`[profile-move] refresh: ${(error as Error).message}`));
    await bringRoutines(journal);

    await step(journal, "finish");
    journal.state = "done";
    journal.finishedAt = stamp();
    await writeJournal(journal);
    deps.changed();
  }

  /** The routines that can be made now, paused; the rest wait (and are said to). */
  async function bringRoutines(journal: MoveJournal) {
    journal.notes = journal.notes.filter((note) => note.code !== "routines-waiting" && note.code !== "routines-failed");
    let waiting = 0;
    let failed = 0;
    for (const item of journal.routines.items) {
      if (item.done) continue;
      try {
        await deps.routines.import(item.bot, item.routine);
        item.done = true;
        await writeJournal(journal);
      } catch (error) {
        if (error instanceof Waiting) waiting += 1;
        else {
          failed += 1;
          log(`[profile-move] routine "${item.routine.title}" of ${item.bot}: ${(error as Error).message}`);
        }
      }
    }
    if (waiting) journal.notes.push({ code: "routines-waiting", count: waiting });
    if (failed) journal.notes.push({ code: "routines-failed", count: failed });
    await writeJournal(journal);
  }

  /** What an earlier try left half made beside a bot's place (`.moving-<slug>-…`). */
  async function removeHalfMade(slug: string) {
    for (const left of await fs.readdir(deps.botsRoot).catch(() => [] as string[]))
      if (left.startsWith(`.moving-${slug}-`))
        await fs.rm(path.join(deps.botsRoot, left), { recursive: true, force: true });
  }

  /** Runs `work` as the one thing going on, so nothing else starts meanwhile. */
  const hold = (journal: MoveJournal, work: () => Promise<void>) => {
    const done = work().finally(() => {
      if (active?.done === done) active = null;
    });
    active = { id: journal.profile.id, done };
    return done;
  };

  // ---------- going back ----------

  /** Takes the copies away (the bots go to the trash) and restores the profile. What the person made in the new organization since stays, and keeps it. */
  const undo = (id: string) => alone(() => undoing(id));
  async function undoing(id: string): Promise<MoveView> {
    const profile = (() => {
      try {
        return profileOf(id);
      } catch {
        throw new MoveError("The profile is gone, so there is nothing to go back to.", 404);
      }
    })();
    const journal = await readJournal(id);
    if (!journal || journal.state === "undone") throw new MoveError("This profile has no move to take back.", 404);
    const store = deps.store();
    if (!store) throw new MoveError("The organizations can't be read right now. Try again in a minute.", 503);
    const finished = hold(journal, async () => {
      const orgId = journal.org.id;
      for (const room of journal.rooms.toReversed()) {
        if (await deps.rooms.get(room.id)) await deps.rooms.delete(room.id);
      }
      // Before the organization was made no bot was copied: a bot under a planned name is one the person made.
      for (const bot of orgId ? journal.bots.toReversed() : []) {
        if (existsSync(path.join(deps.botsRoot, bot.slug)) && store.placements().bots[bot.slug] === orgId)
          await deps.bots.remove(bot.slug);
      }
      for (const bot of journal.bots) await removeHalfMade(bot.slug);
      // Only the items still in the new organization: one the person moved to another organization since stays, and where it is.
      const present = new Set(await deps.vault.ids());
      for (const itemId of orgId ? journal.vault.ids : []) {
        if (store.vaultItemOrganization(itemId) !== orgId) continue;
        if (present.has(itemId)) await deps.vault.remove(itemId);
        store.forgetVaultItem(itemId);
      }
      if (orgId && store.find(orgId)) {
        const placements = store.placements();
        const rooms = await deps.rooms.list();
        const left = {
          bots: Object.entries(placements.bots).filter(
            ([slug, org]) => org === orgId && existsSync(path.join(deps.botsRoot, slug)),
          ).length,
          rooms: Object.entries(placements.rooms).filter(
            ([roomId, org]) => org === orgId && rooms.some((room) => room.id === roomId),
          ).length,
        };
        try {
          store.remove(orgId, left);
          await deps.forgetOrganization(orgId);
          await fs.rm(path.join(deps.appDir, "orgs", orgId), { recursive: true, force: true });
        } catch (error) {
          // It holds something made since (a bot, a room or a Vault item of its own): it stays, with that.
          if (!(error instanceof OrganizationError)) throw error;
          log(`[profile-move] the organization stays: ${error.message}`);
        }
      }
      deps.changed();
      if (!journal.profileWasArchived) await deps.startProfile(profile.id);
      journal.state = "undone";
      journal.finishedAt = stamp();
      await writeJournal(journal);
    }).catch(async (error) => {
      journal.error = error instanceof Error ? error.message : String(error);
      await writeJournal(journal).catch(() => {});
      throw error;
    });
    await finished;
    return view(journal);
  }

  return {
    preview,
    list: listMoves,
    status,
    start,
    resume,
    undo,
    /** The profile being moved now, if any. */
    busy: () => active?.id ?? null,
    /** Resolves when the move running now stops (tests). */
    idle: async () => {
      for (let now = active; now; now = active) await now.done.catch(() => {});
    },
  };
}
export type ProfileMove = ReturnType<typeof createProfileMove>;

// ---------- a bot's folder ----------

/** bot.json for the new bot: its look and notes as they were, not where it lived, its model or approval, or being the main bot. */
function botFile(source: ProfileBot) {
  const meta = withoutHome(withoutTrusted(source.meta)) as Record<string, unknown>;
  for (const key of ["createdBy", "brief", "pendingBrief", "provisioningBrief", "primary"]) delete meta[key];
  return { ...meta, primary: false };
}

/** A room as the new one is made: its own settings, with its members' new slugs, and a model chosen by the profile's account set back to "inherit". */
function roomInput(
  room: Room,
  entry: RoomEntry,
  members: Array<{ slug: string; name: string }>,
  journal: MoveJournal,
): CreateRoomInput & { id: string } {
  const newSlug = new Map(journal.bots.map((bot) => [bot.old, bot.slug]));
  const settings = { ...room.settings } as Record<string, unknown>;
  // The profile's AI account isn't the new organization's: every member keeps its own bot's model.
  settings.model = "inherit";
  if (typeof settings.lead === "string") {
    const lead = newSlug.get(settings.lead);
    settings.lead = lead && members.some((member) => member.slug === lead) ? lead : members[0]?.slug;
  }
  const routing: Record<string, string> = {};
  for (const [oldSlug, line] of Object.entries(room.routing ?? {})) {
    const next = newSlug.get(oldSlug);
    if (next && members.some((member) => member.slug === next)) routing[next] = line;
  }
  return {
    id: entry.id,
    name: entry.name,
    description: room.description,
    guidance: room.guidance,
    section: room.section,
    pinned: room.pinned,
    members,
    settings,
    routing,
  };
}
