// "Move to an organization" for a profile (beta) (profile-move.mts), against real folders, a real registry, Vault and rooms
// store: what a preview says and changes (nothing), what a move brings and where it puts it, that it can be cut anywhere and
// finished, that the profile's own folder is never written, and that it can be taken back.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { appKeysDir } from "./app-keys.mts";
import type { ArchivedRoutine } from "./bot-archive-routines.mts";
import { openOrganizationsStore, type OrganizationsStore } from "./organizations-store.mts";
import { roomMembersProblem } from "./organizations.mts";
import { createProfileMove, MoveError, Waiting, type MoveDeps, type MoveJournal } from "./profile-move.mts";
import type { Profile } from "./profiles.mts";
import { createRooms } from "./rooms.mts";
import { createVault } from "./vault.mts";
import { createVaultAccess } from "./vault-access.mts";

const PROFILE: Profile = {
  id: "work",
  name: "Acme",
  port: 3999,
  t3Url: "http://127.0.0.1:4999",
  environmentId: "env-work",
};

/** Every file under `dir`, with what it holds and its mode: a profile that was only read has the same one after. */
function snapshot(dir: string): string {
  const lines: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current).toSorted()) {
      const full = path.join(current, name);
      const stats = lstatSync(full);
      const rel = path.relative(dir, full);
      if (stats.isDirectory()) {
        lines.push(`d ${rel} ${stats.mode & 0o777}`);
        walk(full);
      } else if (stats.isSymbolicLink()) lines.push(`l ${rel} ${readlinkSync(full)}`);
      else
        lines.push(
          `f ${rel} ${stats.mode & 0o777} ${stats.mtimeMs} ${createHash("sha1").update(readFileSync(full)).digest("hex")}`,
        );
    }
  };
  walk(dir);
  return lines.join("\n");
}

const routine = (title: string): ArchivedRoutine => ({
  title,
  prompt: `Do ${title}`,
  schedule: { type: "interval", everyMs: 3_600_000 },
  threadMode: "continue",
  ownThread: false,
});

async function setup(t: TestContext, options: { wasArchived?: boolean } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "profile-move-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "kinbot");
  const osHome = path.join(root, "os");
  const botsRoot = path.join(home, "bots");
  const appDir = path.join(botsRoot, ".botapp");
  const keysDir = appKeysDir(osHome, home);
  const journalDir = path.join(keysDir, "profile-moves");
  await mkdir(appDir, { recursive: true });
  await mkdir(keysDir, { recursive: true });

  // ----- the profile: two bots, an adopted one, rooms, a Vault, shared memory -----
  const profileDir = path.join(home, "profiles", PROFILE.id);
  const profileBots = path.join(profileDir, "bots");
  const profileApp = path.join(profileBots, ".botapp");
  const profileKeys = appKeysDir(osHome, profileDir);
  await mkdir(profileApp, { recursive: true });
  await mkdir(profileKeys, { recursive: true });
  const writeBot = async (slug: string, meta: object, extra: Record<string, string> = {}) => {
    const dir = path.join(profileBots, slug);
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await mkdir(path.join(dir, "memory"), { recursive: true });
    await mkdir(path.join(dir, ".git"), { recursive: true });
    await writeFile(
      path.join(dir, ".bot", "bot.json"),
      JSON.stringify({ name: slug, createdAt: "2026-01-01T00:00:00Z", ...meta }),
    );
    await writeFile(path.join(dir, "memory", "MEMORY.md"), `# ${slug} memory\n\nThe office code is 4711.\n`);
    await writeFile(path.join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(
      path.join(dir, ".mcp.json"),
      JSON.stringify({ mcpServers: { bot: { url: "http://old-profile/mcp/bot" } } }),
    );
    for (const [rel, text] of Object.entries(extra)) {
      await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
      await writeFile(path.join(dir, rel), text);
    }
  };
  await writeBot(
    "atlas",
    {
      name: "Atlas",
      label: "Research",
      shape: "cube",
      color: "amber",
      primary: true,
      projectId: "old-project-a",
      mainThreadId: "old-thread-a",
      model: { instanceId: "claudeAgent", model: "old" },
    },
    { "library/notes.md": "library note\n" },
  );
  await symlink("library/notes.md", path.join(profileBots, "atlas", "link-inside"));
  await symlink("/etc/hostname", path.join(profileBots, "atlas", "link-outside"));
  await writeBot("beam", { name: "Beam", createdBy: "atlas", brief: "do it" });
  await writeFile(
    path.join(profileApp, "adopted.json"),
    JSON.stringify({
      bots: [
        {
          slug: "mine",
          path: path.join(root, "my-own-project"),
          environmentId: "local",
          projectId: "p",
          adoptedAt: "2026-01-01T00:00:00Z",
          git: null,
          files: [],
          createdDirs: [],
          codexTrust: false,
        },
      ],
    }),
  );
  await writeFile(
    path.join(profileKeys, "bot-homes.json"),
    JSON.stringify({
      atlas: { projectId: "old-project-a", mainThreadId: "old-thread-a" },
      beam: { projectId: "old-project-b", mainThreadId: "old-thread-b" },
    }),
  );
  const oldVault = createVault({
    file: path.join(profileDir, "vault.enc"),
    keyFile: path.join(profileDir, ".vault-key"),
  });
  const login = await oldVault.create({
    type: "login",
    title: "Bank",
    website: "bank.example",
    username: "ana",
    password: "s3cret-pass",
  });
  const contact = await oldVault.create({ type: "contact", name: "Ana", email: "ana@example.com" });
  await writeFile(
    path.join(profileKeys, "vault-access.json"),
    JSON.stringify({ version: 1, bots: { atlas: [login.id], beam: "all" } }),
  );
  await writeFile(
    path.join(profileApp, "rooms.json"),
    JSON.stringify({
      version: 1,
      rooms: [
        {
          id: "aaaa1111",
          name: "Standup",
          description: "daily",
          guidance: "short",
          section: null,
          pinned: true,
          createdAt: "2026-01-01T00:00:00Z",
          settings: {
            mode: "panel",
            defaultResponder: "lead",
            lead: "atlas",
            model: { instanceId: "claudeAgent", model: "old" },
            mentionPolicy: "anywhere",
            allowCrossMentions: true,
            maxWaves: 3,
            maxReplies: 10,
            memberTimeoutMin: 10,
            turnDeadlineMin: 20,
            notifications: true,
          },
          members: [
            {
              slug: "atlas",
              name: "Atlas",
              threadId: "t-1",
              status: "ready",
              model: null,
              runtimeMode: "x",
              lastTurnAt: null,
              addedAt: "2026-01-01T00:00:00Z",
            },
            {
              slug: "beam",
              name: "Beam",
              threadId: "t-2",
              status: "ready",
              model: null,
              runtimeMode: "x",
              lastTurnAt: null,
              addedAt: "2026-01-01T00:00:00Z",
            },
          ],
          formerMembers: [],
          turns: [{ id: "x" }],
          routing: { atlas: "research", beam: "builds" },
        },
        {
          id: "bbbb2222",
          name: "Alone",
          description: "",
          guidance: "",
          section: null,
          pinned: false,
          createdAt: "2026-01-01T00:00:00Z",
          settings: {},
          members: [
            {
              slug: "atlas",
              name: "Atlas",
              threadId: null,
              status: "pending",
              model: null,
              runtimeMode: "x",
              lastTurnAt: null,
              addedAt: "2026-01-01T00:00:00Z",
            },
          ],
          formerMembers: [],
          turns: [],
        },
      ],
    }),
  );
  await writeFile(path.join(profileApp, "shared-memory.md"), "# Shared facts (all Bots)\n\nWe close at 18h.\n");

  // ----- this install: a first organization with a bot called atlas, an own Vault, rooms and Vault lists -----
  await mkdir(path.join(botsRoot, "atlas", ".bot"), { recursive: true });
  await writeFile(path.join(botsRoot, "atlas", ".bot", "bot.json"), JSON.stringify({ name: "Atlas (personal)" }));
  const store: OrganizationsStore = openOrganizationsStore(keysDir);
  t.after(() => store.close());
  store.placeUnowned({ bots: [{ slug: "atlas" }], rooms: [] });
  const home1 = store.list()[0]!.id;
  const vault = createVault({ file: path.join(home, "vault.enc"), keyFile: path.join(home, ".vault-key") });
  const access = createVaultAccess({ file: path.join(keysDir, "vault-access.json"), existingBots: async () => [] });
  const rooms = createRooms({
    file: path.join(appDir, "rooms.json"),
    checkMembers: (room, members) => {
      if (store.count() < 2) return null;
      const org = store.roomPlaced(room.id) ? store.roomOrganization(room.id) : (store.current()?.id ?? null);
      return roomMembersProblem(org, members, (slug) => store.botOrganization(slug));
    },
  });
  await rooms.create({
    name: "Standup",
    members: [
      { slug: "atlas", name: "Atlas" },
      { slug: "zed", name: "Zed" },
    ],
  });

  const calls: string[] = [];
  const state = {
    running: true,
    archived: Boolean(options.wasArchived),
    failOn: new Set<string>(),
    routinesReady: false,
    routinesRead: true,
  };
  const profile = (): Profile => ({ ...PROFILE, archived: state.archived });
  const imported: Array<{ slug: string; title: string }> = [];
  const deps: MoveDeps = {
    home,
    osHome,
    primaryPort: 3780,
    botsRoot,
    appDir,
    journalDir,
    profiles: () => [profile()],
    store: () => store,
    beforeCreate: async () => {},
    stopProfile: async () => {
      calls.push("stop");
      state.archived = true;
      state.running = false;
    },
    startProfile: async () => {
      calls.push("start");
      state.archived = false;
      state.running = true;
    },
    profileRunning: async () => state.running,
    bots: {
      taken: async () => new Set(readdirSync(botsRoot).filter((name) => !name.startsWith("."))),
      prepare: async (slug) => {
        if (state.failOn.has(`prepare:${slug}`)) {
          state.failOn.delete(`prepare:${slug}`);
          throw new Error("the disk said no");
        }
        calls.push(`prepare:${slug}`);
        await access.set(slug, []);
      },
      remove: async (slug) => {
        calls.push(`remove:${slug}`);
        await rm(path.join(botsRoot, slug), { recursive: true, force: true });
        store.forgetBot(slug);
      },
      refresh: async () => {
        calls.push("refresh");
      },
      get: async () => null,
    },
    vault: {
      ids: async () => (await vault.list()).map((item) => item.id),
      adopt: async (items, place) => {
        if (state.failOn.delete("vault")) throw new Error("the Vault was busy");
        return vault.adoptItems(items, { place });
      },
      remove: async (id) => vault.remove(id),
    },
    access: { set: (slug, grant) => access.set(slug, grant) },
    rooms: {
      list: () => rooms.list(),
      get: (id) => rooms.get(id),
      create: (input) => rooms.create(input),
      remove: (id) => rooms.remove(id),
    },
    routines: {
      read: async (_profile, bots) =>
        state.routinesRead
          ? {
              byBot: new Map(
                bots
                  .filter((bot) => bot.slug === "atlas")
                  .map((bot) => [bot.slug, [routine("Morning brief"), routine("Weekly sweep")]]),
              ),
              skipped: [],
            }
          : null,
      import: async (slug, one) => {
        if (!state.routinesReady) throw new Waiting("no AI account yet");
        imported.push({ slug, title: one.title });
      },
    },
    changed: () => calls.push("changed"),
    forgetOrganization: async (id) => {
      calls.push(`forget:${id}`);
    },
  };
  const move = createProfileMove(deps);
  return {
    root,
    home,
    botsRoot,
    appDir,
    profileDir,
    store,
    vault,
    access,
    rooms,
    move,
    state,
    calls,
    imported,
    oldVault,
    login,
    contact,
    home1,
    journalDir,
    deps,
  };
}

const readJournal = async (dir: string) =>
  JSON.parse(await readFile(path.join(dir, "work.json"), "utf8")) as MoveJournal;

test("the preview says what would move, and changes nothing", async (t) => {
  const s = await setup(t);
  const before = snapshot(s.home);
  const shown = await s.move.preview("work");
  assert.equal(shown.organization, "Acme");
  assert.deepEqual(shown.blockers, []);
  assert.deepEqual(
    shown.bots.map((bot) => [bot.slug, bot.becomes]),
    [
      ["atlas", "atlas-2"], // atlas is taken here
      ["beam", "beam"],
    ],
  );
  assert.deepEqual(shown.rooms, [{ name: "Standup", becomes: "Standup (Acme)", members: 2 }]);
  assert.equal(shown.vault.items, 2);
  assert.equal(shown.sharedMemory, true);
  assert.equal(shown.routines, 2);
  const codes = shown.notes.map((note) => note.code);
  for (const code of [
    "adopted",
    "chats",
    "room-skipped",
    "model-reset",
    "account",
    "old-environment",
    "routines-paused",
  ] as const)
    assert.ok(codes.includes(code), `says ${code}`);
  assert.equal(shown.profile.running, true);
  // Nothing was stopped, made or written.
  assert.deepEqual(s.calls, []);
  assert.equal(s.store.count(), 1);
  assert.equal(snapshot(s.home), before);
  assert.equal(existsSync(s.journalDir), false);
});

test("the preview refuses a name taken, a Vault it can't open and says so; another name does", async (t) => {
  const s = await setup(t);
  s.store.create("Acme");
  assert.deepEqual((await s.move.preview("work")).blockers, ["name-taken"]);
  assert.deepEqual((await s.move.preview("work", "Acme Labs")).blockers, []);
  assert.deepEqual((await s.move.preview("work", "")).blockers, ["name-taken"], "an empty name is the profile's own");
  assert.ok((await s.move.preview("work", "x".repeat(61))).blockers.includes("name-long"));
  await rm(path.join(s.profileDir, ".vault-key"));
  assert.ok((await s.move.preview("work", "Acme Labs")).blockers.includes("vault-key"));
  await assert.rejects(s.move.preview("nobody"), /Profile not found/);
});

test("a move brings the bots, Vault, rooms, memory and routines into a new organization, and never writes the profile", async (t) => {
  const s = await setup(t);
  const before = snapshot(s.profileDir);
  const started = await s.move.start("work");
  assert.equal(started.state, "running");
  await s.move.idle();
  const journal = await readJournal(s.journalDir);
  assert.equal(journal.state, "done", journal.error ?? "");
  const org = journal.org.id!;
  assert.equal(s.store.find(org)?.name, "Acme");
  assert.equal(s.calls.filter((call) => call === "stop").length, 1, "its gateway was stopped (archived)");

  // The bots: new places, the registry first, the folder whole.
  assert.deepEqual(s.store.placements().bots, { atlas: s.home1, "atlas-2": org, beam: org });
  const moved = path.join(s.botsRoot, "atlas-2");
  assert.equal(
    await readFile(path.join(moved, "memory", "MEMORY.md"), "utf8"),
    "# atlas memory\n\nThe office code is 4711.\n",
  );
  assert.equal(await readFile(path.join(moved, "library", "notes.md"), "utf8"), "library note\n");
  assert.ok(existsSync(path.join(moved, ".git", "HEAD")), "its git history");
  assert.equal(readlinkSync(path.join(moved, "link-inside")), "library/notes.md");
  assert.ok(!existsSync(path.join(moved, "link-outside")), "a link that reaches out isn't copied");
  assert.ok(!existsSync(path.join(moved, ".mcp.json")), "what names the profile's gateway isn't copied");
  const meta = JSON.parse(await readFile(path.join(moved, ".bot", "bot.json"), "utf8"));
  assert.equal(meta.name, "Atlas");
  assert.equal(meta.color, "amber");
  assert.equal(meta.primary, false, "never a second main bot");
  for (const key of ["projectId", "mainThreadId", "model", "createdBy", "brief"])
    assert.ok(!(key in meta), `${key} stays behind`);
  assert.equal(
    JSON.parse(await readFile(path.join(s.botsRoot, "beam", ".bot", "bot.json"), "utf8")).createdBy,
    undefined,
  );
  assert.equal(
    await readFile(path.join(s.botsRoot, "atlas", ".bot", "bot.json"), "utf8"),
    '{"name":"Atlas (personal)"}',
    "this install's atlas is untouched",
  );
  assert.ok(!readdirSync(s.botsRoot).some((name) => name.startsWith(".moving-")));

  // The Vault: the same items, sealed with this install's key, in the new organization; each bot's list is its own items.
  const items = await s.vault.list();
  assert.deepEqual(items.map((item) => item.id).toSorted(), [s.login.id, s.contact.id].toSorted());
  assert.equal((await s.vault.get(s.login.id, { reveal: true }))?.password, "s3cret-pass");
  assert.equal(s.store.vaultItemOrganization(s.login.id), org);
  assert.equal(s.store.vaultItemOrganization(s.contact.id), org);
  assert.deepEqual(await s.access.itemsFor("atlas-2"), [s.login.id]);
  assert.deepEqual(
    [...(await s.access.itemsFor("beam"))].toSorted(),
    [s.login.id, s.contact.id].toSorted(),
    '"all" becomes the items that moved',
  );

  // The rooms: in the new organization, its members' new slugs, every member in it; its history stays.
  const [room] = (await s.rooms.list()).filter((candidate) => candidate.id === journal.rooms[0]!.id);
  assert.equal(s.store.roomOrganization(room!.id), org);
  assert.deepEqual(
    room!.members.map((member) => member.slug),
    ["atlas-2", "beam"],
  );
  assert.ok(
    room!.members.every((member) => member.threadId === null),
    "new conversations, not the profile's",
  );
  assert.equal(room!.settings.lead, "atlas-2");
  assert.equal(room!.settings.model, "inherit");
  assert.deepEqual(room!.routing, { "atlas-2": "research", beam: "builds" });
  assert.equal(room!.turns.length, 0);
  assert.equal(room!.name, "Standup (Acme)", "a room's name is unique here");

  // The shared memory of the organization.
  assert.equal(
    await readFile(path.join(s.appDir, "orgs", org, "shared-memory.md"), "utf8"),
    "# Shared facts (all Bots)\n\nWe close at 18h.\n",
  );

  // Routines wait for the organization's AI account, and are said to.
  assert.ok(journal.notes.some((note) => note.code === "routines-waiting" && note.count === 2));
  assert.equal(s.imported.length, 0);

  // The profile was only read.
  assert.equal(snapshot(s.profileDir), before);
  const done = await s.move.status("work");
  assert.equal(done.move?.state, "done");
  assert.equal(done.move?.canUndo, true);
  assert.equal(done.move?.canResume, true, "the routines can be tried again");
  await assert.rejects(s.move.start("work"), /moved already/);

  // The account is connected: the routines come, paused (the importer's rule), once.
  s.state.routinesReady = true;
  await s.move.resume("work");
  assert.deepEqual(
    s.imported.map((one) => `${one.slug}:${one.title}`),
    ["atlas-2:Morning brief", "atlas-2:Weekly sweep"],
  );
  assert.ok(!(await readJournal(s.journalDir)).notes.some((note) => note.code === "routines-waiting"));
  assert.equal((await s.move.status("work")).move?.canResume, false);
  await assert.rejects(s.move.resume("work"), /finished/);
});

test("a move cut anywhere is finished, never doubled, and the profile is never half moved", async (t) => {
  const s = await setup(t);
  // Cut in the middle of the bots: the first is in, the second isn't.
  s.state.failOn.add("prepare:beam");
  await s.move.start("work");
  await s.move.idle();
  let journal = await readJournal(s.journalDir);
  assert.equal(journal.state, "failed");
  assert.match(journal.error ?? "", /disk said no/);
  assert.equal((await s.move.status("work")).move?.state, "failed");
  assert.deepEqual(
    journal.bots.map((bot) => bot.state),
    ["copied", "planned"],
  );
  assert.ok(existsSync(path.join(s.botsRoot, "atlas-2")));
  assert.ok(!existsSync(path.join(s.botsRoot, "beam")), "no half-made folder");
  assert.ok(!readdirSync(s.botsRoot).some((name) => name.startsWith(".moving-")));
  const first = lstatSync(path.join(s.botsRoot, "atlas-2")).ino;
  const org = journal.org.id!;

  // Cut in the Vault: its organization was written first, nothing is saved.
  s.state.failOn.add("vault");
  await s.move.resume("work");
  await s.move.idle();
  journal = await readJournal(s.journalDir);
  assert.equal(journal.state, "failed");
  assert.match(journal.error ?? "", /Vault was busy/);
  assert.equal(journal.org.id, org, "the same organization");
  assert.equal(s.store.list().filter((one) => one.name === "Acme").length, 1);
  assert.equal((await s.vault.list()).length, 0);

  // Finished from where it stopped.
  await s.move.resume("work");
  await s.move.idle();
  journal = await readJournal(s.journalDir);
  assert.equal(journal.state, "done", journal.error ?? "");
  assert.equal(lstatSync(path.join(s.botsRoot, "atlas-2")).ino, first, "a bot already in isn't copied again");
  assert.equal(s.calls.filter((call) => call === "prepare:atlas-2").length, 1);
  assert.equal((await s.vault.list()).length, 2);
  assert.equal(
    (await s.rooms.list()).filter((room) => room.name.startsWith("Standup")).length,
    2,
    "this install's and the moved one, once",
  );

  // And running it all again changes nothing.
  const placements = JSON.stringify(s.store.placements());
  const roomsNow = (await s.rooms.list()).length;
  s.state.routinesReady = true;
  await s.move.resume("work");
  assert.equal(JSON.stringify(s.store.placements()), placements);
  assert.equal((await s.rooms.list()).length, roomsNow);
});

test("a gateway that stopped mid-move leaves a record that says so, and the move is finished or taken back from it", async (t) => {
  const s = await setup(t);
  await s.move.start("work");
  await s.move.idle();
  // As if the process died while it ran: the record says running, and nothing is running.
  const file = path.join(s.journalDir, "work.json");
  const journal = JSON.parse(await readFile(file, "utf8")) as MoveJournal;
  journal.state = "running";
  journal.step = "vault";
  journal.vault.done = false;
  journal.bots[0]!.granted = false;
  // The first bot's folder was renamed in, and the record wasn't written before the cut: the folder is there, its row is.
  journal.bots[0]!.state = "planned";
  await writeFile(file, JSON.stringify(journal));
  const inode = lstatSync(path.join(s.botsRoot, "atlas-2")).ino;
  const shown = (await s.move.status("work")).move!;
  assert.equal(shown.state, "interrupted");
  assert.equal(shown.canResume, true);
  assert.equal(shown.canUndo, true);
  await s.move.resume("work");
  await s.move.idle();
  assert.equal((await readJournal(s.journalDir)).state, "done");
  assert.equal((await s.vault.list()).length, 2, "the items that were in aren't doubled");
  assert.equal(lstatSync(path.join(s.botsRoot, "atlas-2")).ino, inode, "a folder that is in isn't made again");
  assert.equal(s.calls.filter((call) => call === "prepare:atlas-2").length, 1);
});

test("taking a move back removes the copies, restores the profile, and leaves the profile as it was", async (t) => {
  const s = await setup(t);
  const before = snapshot(s.profileDir);
  await s.move.start("work");
  await s.move.idle();
  const org = (await readJournal(s.journalDir)).org.id!;
  const undone = await s.move.undo("work");
  assert.equal(undone.state, "undone");
  assert.ok(s.calls.includes("start"), "the profile runs again");
  assert.equal(s.store.find(org), null, "its organization is gone");
  assert.deepEqual(s.store.placements().bots, { atlas: s.home1 });
  assert.ok(!existsSync(path.join(s.botsRoot, "atlas-2")));
  assert.ok(!existsSync(path.join(s.botsRoot, "beam")));
  assert.ok(existsSync(path.join(s.botsRoot, "atlas")), "this install's own bot is untouched");
  assert.equal((await s.vault.list()).length, 0);
  assert.ok(!existsSync(path.join(s.appDir, "orgs", org)));
  assert.deepEqual(
    (await s.rooms.list()).map((room) => room.name),
    ["Standup"],
    "only this install's own room is left",
  );
  assert.ok(s.calls.some((call) => call.startsWith("forget:")));
  assert.equal(snapshot(s.profileDir), before);
  assert.equal((await s.move.status("work")).move?.state, "undone");
  await assert.rejects(s.move.undo("work"), /no move to take back/);

  // It can be moved again, and the second one is a whole one.
  await s.move.start("work");
  await s.move.idle();
  assert.equal((await readJournal(s.journalDir)).state, "done");
  assert.equal(s.store.list().length, 2);
});

test("taking a move back keeps what was made in the organization since, and an archived profile stays archived", async (t) => {
  const s = await setup(t, { wasArchived: true });
  s.state.running = false;
  await s.move.start("work");
  await s.move.idle();
  const org = (await readJournal(s.journalDir)).org.id!;
  // Someone made a bot in the new organization after the move.
  await mkdir(path.join(s.botsRoot, "later", ".bot"), { recursive: true });
  await writeFile(path.join(s.botsRoot, "later", ".bot", "bot.json"), "{}");
  s.store.placeBot("later", org, { fresh: true });
  await s.move.undo("work");
  assert.ok(s.store.find(org), "the organization stays with what it holds");
  assert.ok(existsSync(path.join(s.botsRoot, "later")));
  assert.ok(!existsSync(path.join(s.botsRoot, "beam")));
  assert.ok(!s.calls.includes("start"), "it was archived before: it stays archived");
});

test("a move leaves routines it can't read said, and one whose profile is gone can't be taken back", async (t) => {
  const s = await setup(t);
  s.state.routinesRead = false;
  const shown = await s.move.preview("work");
  assert.equal(shown.routines, null);
  assert.ok(shown.notes.some((note) => note.code === "routines-unreadable"));
  await s.move.start("work");
  await s.move.idle();
  assert.ok((await readJournal(s.journalDir)).notes.some((note) => note.code === "routines-unreadable"));
  const other = createProfileMove({ ...s.deps, profiles: () => [] });
  await assert.rejects(
    other.undo("work"),
    (error: unknown) => error instanceof MoveError && /nothing to go back to/.test(error.message),
  );
});

test("a record that can't be read stops a new move, and one move runs at a time", async (t) => {
  const s = await setup(t);
  await mkdir(s.journalDir, { recursive: true });
  await writeFile(path.join(s.journalDir, "work.json"), "{ not json");
  await assert.rejects(s.move.start("work"), /can't be read/);
  await rm(path.join(s.journalDir, "work.json"));
  const first = s.move.start("work");
  await assert.rejects(s.move.start("work"), /being moved/);
  await first;
  await s.move.idle();
  assert.equal(s.move.busy(), null);
});

test("a bot made here under a name a move planned is a conflict said plainly, never overwritten", async (t) => {
  const s = await setup(t);
  s.state.failOn.add("prepare:beam");
  await s.move.start("work");
  await s.move.idle();
  // Someone makes a bot called beam, in no organization the move knows.
  await mkdir(path.join(s.botsRoot, "beam", ".bot"), { recursive: true });
  await writeFile(path.join(s.botsRoot, "beam", ".bot", "bot.json"), '{"name":"Not ours"}');
  await s.move.resume("work");
  await s.move.idle();
  const journal = await readJournal(s.journalDir);
  assert.equal(journal.state, "failed");
  assert.match(journal.error ?? "", /made here since the move began/);
  assert.equal(await readFile(path.join(s.botsRoot, "beam", ".bot", "bot.json"), "utf8"), '{"name":"Not ours"}');
});
