// fork: "Make a bot from a project" (delivery 8, frame "07 · Modal · Adopt project"). The dialog mounted in happy-dom
// with the gateway answered by the test: the projects with their threads counted, what the main conversation is, the
// step to the face, making the bot (and the first one being the main bot), and the states around the list.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("adopt-project", (path) =>
  [
    `export { AdoptProjectDialog } from ${path("components/fork/AdoptProject.tsx")};`,
    `export { choiceThreadId, defaultChoice, latestDetail, projectThreadCount, shortPath, threadCountLabel } from ${path("lib/fork/adopt.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
  ].join("\n"),
);
const { h, click, typeInto, buttonNamed } = env;
const {
  AdoptProjectDialog,
  choiceThreadId,
  defaultChoice,
  latestDetail,
  projectThreadCount,
  shortPath,
  threadCountLabel,
  useApp,
  t3,
} = env.mod as any;
const css = await readFile(new URL("../src/fork.css", import.meta.url), "utf8");
after(() => env.close());

const project = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id,
  title,
  workspaceRoot: `/home/me/code/${title}`,
  environmentId: "local",
  archived: false,
  exists: true,
  git: true,
  ...extra,
});
const thread = (id: string, projectId: string, title: string, at: string, extra: Record<string, unknown> = {}) => ({
  id,
  projectId,
  title,
  archivedAt: null,
  updatedAt: at,
  latestUserMessageAt: at,
  lineage: { parentThreadId: null, rootThreadId: id },
  ...extra,
});
let projects: any[];
let listFails: boolean;
let calls: { method: string; path: string; body: any }[];
beforeEach(() => {
  listFails = false;
  calls = [];
  projects = [
    project("p1", "threebot-fork"),
    project("p2", "checkwork"),
    project("p3", "blog", { archived: true, git: false }),
  ];
  globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (path === "/api/adoptable-projects") {
      return listFails ? Response.json({ error: "T3 is not answering" }, { status: 500 }) : Response.json({ projects });
    }
    if (path === "/api/bots/adopt") return Response.json({ slug: "fork", name: body.name, mainThreadId: "t-main" });
    if (path.startsWith("/api/bots/") && method === "PUT") return Response.json({ slug: "fork" });
    if (path === "/api/bots") return Response.json({ bots: [] });
    return Response.json({});
  }) as typeof fetch;
  t3.call = async () => ({});
  t3.dispatch = async () => ({ sequence: 1 });
  useApp.setState({
    bots: {},
    historicalBots: {},
    threads: {
      a: thread("a", "p1", "Refactor sidebar", "2026-12-05T10:00:00Z"),
      b: thread("b", "p1", "Fix the build", "2026-12-04T10:00:00Z"),
      c: thread("c", "p1", "Old", "2026-12-01T10:00:00Z", { archivedAt: "2026-12-02T10:00:00Z" }),
      d: thread("d", "p2", "Checks", "2026-12-03T10:00:00Z"),
    },
    dialog: "adopt-project",
    toast: null,
  });
});
afterEach(() => env.unmount());

const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const open = async () => {
  await env.mount(h(AdoptProjectDialog));
  await settle();
};
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-adopt-project")].find((el) =>
    el.querySelector(".kin-adopt-name")!.textContent!.startsWith(name),
  )!;
const choice = (title: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>(".kin-adopt-choice[role=radio]")].find((el) =>
    typeof title === "string" ? el.textContent!.startsWith(title) : title.test(el.textContent!),
  );
const dialog = () => document.querySelector<HTMLElement>("[data-bot-modal]");

test("the projects are listed with their folder and how many threads they have", async () => {
  await open();
  assert.match(dialog()!.textContent!, /Make a bot from a project/);
  assert.match(
    document.querySelector(".kin-modal-note")!.textContent!,
    /It keeps its folder and becomes a bot with a face\./,
  );
  assert.deepEqual(
    [...document.querySelectorAll(".kin-adopt-project")].map((el) => el.querySelector(".kin-adopt-count")!.textContent),
    ["2 threads", "1 thread", "no threads"],
  );
  assert.match(row("blog").textContent!, /Archived/);
  assert.ok(row("threebot-fork").querySelector(".kin-adopt-path")!.textContent === "/home/me/code/threebot-fork");
});

test("nothing can go on before a project is picked, and the choice appears with it", async () => {
  await open();
  assert.ok(buttonNamed("Next: give it a face")!.disabled);
  assert.ok(!document.querySelector(".kin-adopt-main"));
  await click(row("threebot-fork"));
  assert.ok(row("threebot-fork").getAttribute("aria-checked") === "true");
  assert.ok(!buttonNamed("Next: give it a face")!.disabled);
  assert.ok(
    choice("Keep the latest thread and its history")!.getAttribute("aria-checked") === "true",
    "it keeps the latest by default",
  );
  assert.match(choice("Keep the latest")!.textContent!, /“Refactor sidebar” · the latest of 2 threads/);
  assert.match(choice("Start a new conversation")!.textContent!, /The 2 threads stay in the project/);
});

test("a project with no thread to keep starts a new conversation", async () => {
  await open();
  await click(row("blog"));
  assert.ok(!choice("Keep the latest"));
  assert.ok(choice("Start a new conversation")!.getAttribute("aria-checked") === "true");
  assert.match(choice("Start a new conversation")!.textContent!, /A fresh thread in this project/);
});

test("the person can keep another thread", async () => {
  await open();
  await click(row("threebot-fork"));
  const select = document.querySelector<HTMLButtonElement>("#kin-adopt-thread")!;
  assert.ok(select.getAttribute("role") === "combobox");
  await click(select);
  assert.deepEqual(
    [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent),
    ["Choose a thread…", "Refactor sidebar", "Fix the build"],
  );
  await click(document.querySelector('[role="option"][data-value="b"]'));
  assert.ok(select.textContent === "Fix the build", "the trigger shows the thread");
  assert.ok(choice("Keep the latest")!.getAttribute("aria-checked") === "false");
  await click(buttonNamed("Next: give it a face"));
  await click(buttonNamed(/Make /));
  await settle();
  const made = calls.find((c) => c.path === "/api/bots/adopt");
  assert.ok(made, "the gateway was asked");
  assert.ok(made.body.threadId === "b");
});

test("Next opens the face step with the project's name, and Back keeps what was picked", async () => {
  await open();
  await click(row("checkwork"));
  await click(buttonNamed("Next: give it a face"));
  assert.match(dialog()!.textContent!, /Give checkwork a face/);
  assert.ok((document.querySelector("#kin-new-bot-name") as HTMLInputElement).value === "checkwork");
  assert.match(dialog()!.textContent!, /It works in \/home\/me\/code\/checkwork/);
  await click(buttonNamed("Back", dialog()!));
  assert.ok(row("checkwork").getAttribute("aria-checked") === "true");
});

test("making the bot sends the project, the main thread and the face, and the first bot is the main one", async () => {
  await open();
  await click(row("checkwork"));
  await click(buttonNamed("Next: give it a face"));
  await typeInto(document.querySelector("#kin-new-bot-name"), "Checks");
  await click(buttonNamed("Make Checks"));
  await settle();
  const post = calls.find((c) => c.path === "/api/bots/adopt");
  assert.ok(post, "the project was adopted");
  assert.ok(
    post.body.projectId === "p2" &&
      post!.body.name === "Checks" &&
      post!.body.threadId === "d" &&
      post!.body.primary === true,
  );
  assert.ok(post!.body.shape === "squircle");
  assert.ok(useApp.getState().dialog === null, "the dialog is done");
});

test("a name another bot has is refused before anything is sent", async () => {
  useApp.setState({ bots: { atlas: { slug: "atlas", name: "Atlas" } } });
  await open();
  await click(row("checkwork"));
  await click(buttonNamed("Next: give it a face"));
  await typeInto(document.querySelector("#kin-new-bot-name"), "Atlas");
  await click(buttonNamed("Make Atlas"));
  assert.match(dialog()!.textContent!, /Another bot is already called Atlas/);
  assert.ok(!calls.some((c) => c.method === "POST"));
});

test("a list that won't load says so and can be asked for again", async () => {
  listFails = true;
  await open();
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /T3 is not answering/);
  listFails = false;
  await click(buttonNamed("Try again"));
  await settle();
  assert.ok(document.querySelectorAll(".kin-adopt-project").length === 3);
});

test("a machine whose projects are all bots already says so", async () => {
  projects = [];
  await open();
  assert.match(dialog()!.textContent!, /Every T3 project on this machine is a bot already\./);
});

// fork (#84, L4): on a Mac a project in Documents can't be read until Kinbot's runtime has Full Disk Access; it used to vanish.
test("a project Kinbot can't read is listed with why, and can't be picked", async () => {
  const why =
    "Kinbot can't read this project's folder (EPERM). On a Mac, give the program that runs it Full Disk Access.";
  projects = [project("p1", "threebot-fork"), project("p9", "notes", { exists: false, blocked: why })];
  await open();
  assert.equal(document.querySelectorAll(".kin-adopt-project[role=radio]").length, 1);
  const blocked = document.querySelector<HTMLElement>(".kin-adopt-project[data-blocked]")!;
  assert.match(blocked.textContent!, /notes/);
  assert.match(blocked.textContent!, /Full Disk Access/);
  assert.equal(blocked.getAttribute("aria-disabled"), "true");
  await click(blocked);
  assert.equal(document.querySelector(".kin-adopt-main"), null, "nothing was picked");
});

test("a machine whose only projects can't be read says why, not that they are all bots", async () => {
  projects = [project("p9", "notes", { exists: false, blocked: "Kinbot can't read this project's folder (EPERM)." })];
  await open();
  assert.doesNotMatch(dialog()!.textContent!, /Every T3 project on this machine is a bot already/);
  assert.match(dialog()!.textContent!, /can't read this project's folder/);
});

test("Cancel and Escape leave without making anything", async () => {
  await open();
  await click(buttonNamed("Cancel"));
  assert.ok(useApp.getState().dialog === null);
  assert.ok(!calls.some((c) => c.method === "POST"));
});

test("what the project step says follows the project's threads", () => {
  const threads = Object.values(useApp.getState().threads) as any[];
  assert.ok(projectThreadCount(threads, "p1") === 2 && projectThreadCount(threads, "p9") === 0);
  assert.ok(
    threadCountLabel(0) === "no threads" && threadCountLabel(1) === "1 thread" && threadCountLabel(12) === "12 threads",
  );
  const keep = threads
    .filter((t) => t.projectId === "p1" && !t.archivedAt)
    .toSorted((x, y) => y.updatedAt.localeCompare(x.updatedAt));
  assert.ok(choiceThreadId({ kind: "latest" }, keep) === "a" && choiceThreadId({ kind: "new" }, keep) === null);
  assert.ok(
    choiceThreadId({ kind: "thread", id: "zzz" }, keep) === undefined &&
      choiceThreadId({ kind: "latest" }, []) === undefined,
    "a kept thread that is gone is no choice, never a new conversation",
  );
  assert.ok(defaultChoice(keep).kind === "latest" && defaultChoice([]).kind === "new");
  assert.ok(latestDetail(keep, 1) === "“Refactor sidebar”" && latestDetail([], 0) === "");
  assert.ok(shortPath("/home/me/code/x", "/home/me") === "~/code/x" && shortPath("/srv/x", "/home/me") === "/srv/x");
});

test("the stylesheet gives the projects and choices their look", () => {
  for (const rule of [".kin-adopt-project", ".kin-adopt-choice", ".kin-adopt-face"])
    assert.ok(css.includes(rule), `${rule} is styled`);
});

// The gateway lists other machines' projects too (Threebot's remote adoption). This screen has no host picker and its
// adopt call sends no environmentId, so one of them would be adopted on this machine's gateway as if it were here.
test("a project on another machine is not offered: this screen can't say where to adopt it", async () => {
  projects = [
    project("p1", "threebot-fork"),
    project("p9", "nas-backups", { environmentId: "env-nas", machineLabel: "NAS" }),
    project("p2", "checkwork", { environmentId: undefined }),
  ];
  await open();
  const names = [...document.querySelectorAll<HTMLElement>(".kin-adopt-name")].map((el) => el.textContent);
  assert.deepEqual(names.toSorted(), ["checkwork", "threebot-fork"]);
  assert.ok(!dialog()!.textContent!.includes("nas-backups"));
});
