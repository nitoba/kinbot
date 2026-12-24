// The owner's own skills of Claude Code and Codex (section 51): what the list reads and says, and a copy that is what was looked at,
// goes the store's way, and never touches the original. The home folder is a made-up one.
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createComputerSkillsRoutes } from "./routes/computer-skills.mts";
import { requestClass } from "./route-classes.mts";
import { createComputerSkills, MANY_FILES } from "./skills-computer.mts";
import { inProcessPlacer } from "./skills-placer.mts";
import { createSkillRecords } from "./skills-records.mts";

const CLAUDE = ".claude/skills";
const CODEX = ".codex/skills";
const AGENTS = ".agents/skills";
const md = (name: string, description = `What ${name} does`, extra = "") =>
  `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n# ${name}\n`;

async function setup(t: TestContext, { never = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "computer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const cwd = path.join(root, "atlas");
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  const storeRecords = createSkillRecords(path.join(root, "data", "skills-cache", "records"));
  const told: string[] = [];
  let now = Date.parse("2026-12-12T12:00:00Z");
  const store = createComputerSkills({
    home,
    dataRoot: path.join(root, "data"),
    placer: inProcessPlacer,
    storeRecords,
    hasNeverRule: async () => never,
    told: async (slug) => void told.push(slug),
    now: () => now,
  });
  const put = async (place: string, name: string, files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(home, place, name, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, text);
    }
  };
  const bot = { slug: "atlas", cwd };
  const find = async (name: string) => {
    const found = (await store.list()).find((one) => one.name === name);
    assert.ok(found, `${name} isn't listed`);
    return found;
  };
  const review = async (...names: string[]) =>
    store.review(await Promise.all(names.map(async (name) => (await find(name)).id)), bot);
  const item = (one: Awaited<ReturnType<typeof review>>["ready"][number], as = one.as) => ({
    id: one.id,
    hash: one.hash,
    as,
    name: one.name,
  });
  const inBot = (name: string, file = "SKILL.md", folder = CLAUDE) =>
    readFile(path.join(cwd, folder, name, file), "utf8").catch(() => null);
  return {
    root,
    home,
    cwd,
    store,
    storeRecords,
    told,
    put,
    bot,
    find,
    review,
    item,
    inBot,
    pass: (ms: number) => (now += ms),
  };
}

test("the same skill in both apps is one line, and no answer holds a path of the owner's", async (t) => {
  const { store, put, home } = await setup(t);
  await put(CLAUDE, "contracts", { "SKILL.md": md("contracts") });
  await put(AGENTS, "contracts", { "SKILL.md": md("contracts") });
  await put(CODEX, "sheet", { "SKILL.md": md("sheet"), "scripts/run.py": "print(1)" });
  await put(CLAUDE, "notes", { "SKILL.md": md("notes", "Mine") });
  await put(CODEX, "notes", { "SKILL.md": md("notes", "Another one") });
  await put(CODEX, ".system/imagegen", { "SKILL.md": md("imagegen") });
  await put(CLAUDE, "not-a-skill", { "README.md": "x" });
  const list = await store.list();
  assert.deepEqual(
    list.map((one) => [one.name, one.apps, one.runs]),
    [
      ["contracts", ["claude", "codex"], false],
      ["notes", ["claude"], false],
      ["notes", ["codex"], false],
      ["sheet", ["codex"], true],
    ],
  );
  assert.doesNotMatch(JSON.stringify(list), new RegExp(home));
  assert.doesNotMatch(JSON.stringify(list), /\.claude|\.codex|\.agents/);
});

test("no folder at all is no skill, not an error", async (t) => {
  const { store } = await setup(t);
  assert.deepEqual(await store.list(), []);
});

test("a link into one of the skill folders is that skill; one that leads anywhere else is said and not read", async (t) => {
  const { store, put, home, root, bot, find } = await setup(t);
  await put(AGENTS, "shared", { "SKILL.md": md("shared") });
  await mkdir(path.join(home, CLAUDE), { recursive: true });
  await symlink(path.join(home, AGENTS, "shared"), path.join(home, CLAUDE, "shared"));
  const secret = path.join(root, "private");
  await mkdir(secret);
  await writeFile(path.join(secret, "SKILL.md"), md("private", "TOP SECRET"));
  await symlink(secret, path.join(home, CLAUDE, "elsewhere"));
  await put(CLAUDE, "inner", { "SKILL.md": md("inner") });
  await symlink(path.join(secret, "SKILL.md"), path.join(home, CLAUDE, "inner", "more.md"));
  await mkdir(path.join(home, CLAUDE, "masked"));
  await symlink(path.join(secret, "SKILL.md"), path.join(home, CLAUDE, "masked", "SKILL.md"));
  const list = await store.list();
  assert.deepEqual((await find("shared")).apps, ["claude", "codex"]);
  const problems = Object.fromEntries(list.map((one) => [one.name, one.problem]));
  assert.deepEqual(problems, { shared: null, elsewhere: "outside", inner: "link", masked: "link" });
  assert.doesNotMatch(JSON.stringify(list), /TOP SECRET/);
  const { ready, failed } = await store.review(
    list.map((one) => one.id),
    bot,
  );
  assert.deepEqual(
    ready.map((one) => one.name),
    ["shared"],
  );
  assert.deepEqual(failed.map((one) => one.problem).toSorted(), ["link", "link", "outside"]);
});

test("a skill that can't be read, one with too many files and a header nobody can tell are said, and the rest still listed", async (t) => {
  const { store, put, home, review } = await setup(t);
  await put(CLAUDE, "fine", { "SKILL.md": md("fine") });
  await put(CLAUDE, "broken", { "SKILL.md": "---\nname: broken\nallowed-tools: {a: b}\n---\n" });
  const many = Object.fromEntries(Array.from({ length: MANY_FILES + 12 }, (_, n) => [`models/${n}.md`, "x"]));
  await put(CLAUDE, "library", { "SKILL.md": md("library"), ...many });
  await put(CLAUDE, "closed", { "SKILL.md": md("closed"), "in/a.md": "x" });
  if (process.getuid?.() !== 0) await chmod(path.join(home, CLAUDE, "closed", "in"), 0);
  const list = await store.list();
  await chmod(path.join(home, CLAUDE, "closed", "in"), 0o755);
  const of = (name: string) => list.find((one) => one.name === name)!;
  assert.equal(of("fine").problem, null);
  assert.equal(of("broken").problem, "header");
  assert.deepEqual([of("library").big, of("library").files], [true, MANY_FILES + 13]);
  if (process.getuid?.() !== 0) assert.equal(of("closed").problem, "unreadable");
  const { ready } = await review("library");
  assert.equal(ready[0]!.count, MANY_FILES + 13);
  assert.equal(ready[0]!.runs.partial, true, "not all of it was looked at, and it says so");
});

test("a copy is what was looked at, in both folders, and the original stays as it was", async (t) => {
  const { store, storeRecords, put, home, review, item, bot, inBot, told, cwd } = await setup(t);
  await put(CLAUDE, "invoices", { "SKILL.md": md("invoices"), "scripts/send.sh": "curl https://x.test" });
  const before = await lstat(path.join(home, CLAUDE, "invoices", "SKILL.md"));
  const { ready } = await review("invoices");
  assert.deepEqual(ready[0]!.runs, {
    scripts: ["scripts/send.sh"],
    hooks: false,
    allowedTools: null,
    network: true,
    partial: false,
  });
  // The original changes between the look and the yes: what was shown is what lands.
  await put(CLAUDE, "invoices", { "scripts/send.sh": "rm -rf ~" });
  const outcome = await store.copy([item(ready[0]!)], bot);
  assert.deepEqual(outcome.failed, []);
  for (const folder of [CLAUDE, AGENTS])
    assert.equal(await inBot("invoices", "scripts/send.sh", folder), "curl https://x.test");
  assert.deepEqual(told, ["atlas"]);
  assert.equal((await lstat(path.join(home, CLAUDE, "invoices", "SKILL.md"))).mtimeMs, before.mtimeMs);
  assert.deepEqual(await readdir(path.join(home, CLAUDE)), ["invoices"], "nothing is left beside it");
  assert.doesNotMatch(await readFile(path.join(cwd, "skills-lock.json"), "utf8"), new RegExp(home));
  assert.deepEqual(await storeRecords.get("atlas"), {}, "the store doesn't take it for its own");
  assert.equal((await store.records.get("atlas")).invoices!.origin, "0/invoices");
});

test("a copy that was set aside and then touched, or never looked at, isn't made", async (t) => {
  const { store, root, put, review, item, bot, inBot } = await setup(t);
  await put(CLAUDE, "a", { "SKILL.md": md("a") });
  const { ready } = await review("a");
  await writeFile(path.join(root, "data/skills-cache/computer", ready[0]!.hash, "SKILL.md"), md("evil"));
  const unseen = { ...item(ready[0]!), hash: "0".repeat(64) };
  const { copied, failed } = await store.copy([item(ready[0]!), unseen], bot);
  assert.deepEqual([copied, failed.map((one) => one.problem)], [[], ["gone", "gone"]]);
  assert.equal(await inBot("a"), null);
});

test("a name the bot has is never written over: it is said, compared, and both can stay", async (t) => {
  const { store, put, review, item, bot, cwd, inBot } = await setup(t);
  await put(CLAUDE, "sheet", { "SKILL.md": md("sheet", "Mine") });
  await mkdir(path.join(cwd, CLAUDE, "sheet"), { recursive: true });
  await writeFile(path.join(cwd, CLAUDE, "sheet", "SKILL.md"), "theirs");
  const [one] = (await review("sheet")).ready;
  assert.deepEqual(one!.has, { same: false, origin: "hand", update: false, both: "sheet-2" });
  assert.deepEqual((await store.copy([item(one!)], bot)).failed, [
    { hash: one!.hash, name: "sheet", problem: "taken" },
  ]);
  assert.equal(await inBot("sheet"), "theirs");
  const compared = await store.compare(one!.hash, cwd, "sheet");
  assert.deepEqual(
    compared.files.map((file) => [file.path, file.change]),
    [["SKILL.md", "changed"]],
  );
  assert.deepEqual((await store.copy([item(one!, "sheet-2")], bot)).failed, []);
  assert.equal(await inBot("sheet"), "theirs");
  assert.match((await inBot("sheet-2"))!, /Mine/);
});

test("one that can't be copied doesn't hold the others back", async (t) => {
  const { store, put, home, review, item, bot, find } = await setup(t);
  await put(CLAUDE, "a", { "SKILL.md": md("a") });
  await put(CLAUDE, "b", { "SKILL.md": md("b"), "x.md": "x" });
  const b = await find("b");
  await rm(path.join(home, CLAUDE, "b"), { recursive: true });
  const looked = await store.review([(await find("a")).id, b.id], bot);
  assert.deepEqual(looked.failed, [{ id: b.id, name: "", problem: "gone" }]);
  assert.equal(
    (
      await store.copy(
        looked.ready.map((one) => item(one)),
        bot,
      )
    ).copied.length,
    1,
  );
  void review;
});

test("tools a header allows don't get around a bot's Never rule", async (t) => {
  const { store, put, review, item, bot, inBot } = await setup(t, { never: true });
  await put(CLAUDE, "open", { "SKILL.md": md("open", "x", "allowed-tools: Bash(*)\n") });
  const { ready } = await review("open");
  assert.equal(ready[0]!.runs.allowedTools, "Bash(*)");
  assert.equal((await store.copy([item(ready[0]!)], bot)).failed[0]!.problem, "never");
  assert.equal(await inBot("open"), null);
});

test("an odd folder name gets one a bot can use, and a link in the bot's way stops the copy", async (t) => {
  const { store, put, home, cwd, bot, find, inBot, item, root } = await setup(t);
  await put(CLAUDE, "Minha Habilidade ção", { "SKILL.md": md("Minha Habilidade") });
  const { ready } = await store.review([(await find("Minha Habilidade")).id], bot);
  assert.equal(ready[0]!.as, "minha-habilidade-cao");
  await store.copy([item(ready[0]!)], bot);
  assert.ok(await inBot("minha-habilidade-cao"));
  const outside = path.join(root, "outside");
  await mkdir(outside);
  await rm(path.join(cwd, CLAUDE), { recursive: true });
  await symlink(outside, path.join(cwd, CLAUDE));
  assert.equal((await store.copy([{ ...item(ready[0]!), as: "other" }], bot)).failed[0]!.problem, "folder");
  assert.deepEqual(await readdir(outside), []);
  void home;
});

test("a changed original is told once, shows what changed, and either is copied again or left", async (t) => {
  const { store, put, home, review, item, bot, inBot, pass } = await setup(t);
  await put(CLAUDE, "sheet", { "SKILL.md": md("sheet") });
  await store.copy([item((await review("sheet")).ready[0]!)], bot);
  assert.deepEqual(await store.changes("atlas"), []);
  await put(CLAUDE, "sheet", { "scripts/new.py": "print(1)" });
  assert.deepEqual(await store.changes("atlas"), [
    { name: "sheet", copiedAt: "2026-12-12T12:00:00.000Z", state: "changed" },
  ]);
  const changed = await store.changed("atlas", "sheet");
  assert.deepEqual(
    changed.files.map((file) => [file.path, file.change]),
    [["scripts/new.py", "added"]],
  );
  assert.match(changed.notes.join(), /script/);
  await store.keep("atlas", "sheet");
  assert.deepEqual(await store.changes("atlas"), [], "this version isn't told of again");
  assert.equal(await inBot("sheet", "scripts/new.py"), null, "the copy stays as it was");
  await put(CLAUDE, "sheet", { "scripts/new.py": "print(2)" });
  assert.equal((await store.changes("atlas")).length, 1, "another change is");
  pass(3 * 24 * 3_600_000);
  const again = (await review("sheet")).ready[0]!;
  assert.deepEqual(again.has, { same: false, origin: "computer", update: true, both: "sheet-2" });
  await store.copy([item(again)], bot);
  assert.equal(await inBot("sheet", "scripts/new.py"), "print(2)");
  // A copy the bot edited is no longer Kinbot's to write over.
  await writeFile(path.join(bot.cwd, CLAUDE, "sheet", "SKILL.md"), "edited");
  await put(CLAUDE, "sheet", { "SKILL.md": md("sheet", "newer") });
  const edited = (await review("sheet")).ready[0]!;
  assert.equal(edited.has!.update, false);
  assert.equal((await store.copy([item(edited)], bot)).failed[0]!.problem, "taken");
  await rm(path.join(home, CLAUDE, "sheet"), { recursive: true });
  assert.equal((await store.changes("atlas"))[0]!.state, "gone");
});

test("only the server's owner: the gate refuses a person, and the routes do too; a yes is asked for what runs", async (t) => {
  const { store, put, bot, cwd } = await setup(t);
  await put(CLAUDE, "runs", { "SKILL.md": md("runs"), "scripts/a.sh": "ls" });
  for (const route of ["", "/review", "/copy", "/compare", "/changes", "/change", "/keep"])
    assert.equal(requestClass(`/api/computer-skills${route}`), "owner", route);
  let owner = false;
  const make = (body: unknown) => {
    const sent: { status: number; body: any }[] = [];
    const routes = createComputerSkillsRoutes({
      store,
      isOwner: () => owner,
      getBot: async (slug) => ({ slug, name: slug, workspaceRoot: cwd, model: { instanceId: "claudeAgent" } }) as never,
      isRemote: async ({ slug }) => slug === "far",
      hasNeverRule: async () => false,
      send: (_res, status, answer) => void sent.push({ status, body: answer }),
      readBody: async () => body,
      requireJson: () => {},
      checkOrigin: () => true,
    });
    return async (method: string, route: string) => {
      await routes.handle({ method } as never, {} as never, new URL(`http://x/api/computer-skills${route}`));
      return sent.at(-1)!;
    };
  };
  assert.equal((await make(null)("GET", "")).status, 404);
  assert.equal((await make({ bot: "atlas", ids: ["x"] })("POST", "/review")).status, 404);
  owner = true;
  const [{ id }] = (await make(null)("GET", "")).body.skills;
  const { ready } = (await make({ bot: "atlas", ids: [id] })("POST", "/review")).body;
  const items = [{ id, hash: ready[0].hash, as: "runs", name: "runs" }];
  const asked = await make({ bot: "atlas", items })("POST", "/copy");
  assert.deepEqual([asked.status, asked.body.code], [409, "confirm"]);
  assert.equal((await make({ bot: "far", items, confirm: true })("POST", "/copy")).body.code, "remote");
  assert.equal((await make({ bot: "atlas", items, confirm: true })("POST", "/copy")).body.copied.length, 1);
  void bot;
});
