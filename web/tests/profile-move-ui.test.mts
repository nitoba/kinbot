// Moving a profile (beta) into an organization (#306), the page's side: the button says where a profile went, the pane shows what
// would move and what stays behind before anything starts, checks the name in place, follows the move step by step, says why it
// stopped and how to go on, and takes it back only after asking. Every word has its catalog entry in both languages.
// Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { EN } from "../../shared/i18n/catalog.mts";
import { translate, type Locale, type MessageKey } from "../../shared/i18n/index.mts";
import { moduleEnv } from "./harness.mts";

type Store<T> = { getState: () => T; setState: (patch: Partial<T>) => void };
const env = await moduleEnv<{
  ProfileMovePane: unknown;
  MoveProfileButton: unknown;
  useProfileMoves: Store<{ moves: Record<string, any> | null; open: string | null }>;
  useOrganizations: Store<Record<string, any>>;
  noteText: (note: object) => string;
  blockerText: (code: string) => string;
  sizeText: (bytes: number) => string;
  moveProgress: (move: object) => number;
}>(
  "profile-move-ui",
  (path) => `export { ProfileMovePane, MoveProfileButton } from ${path("components/kinbot/ProfileMove.tsx")};
             export { useProfileMoves, noteText, blockerText, sizeText, moveProgress } from ${path("lib/kinbot/profileMove.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};`,
);
const { h, mod } = env;
after(() => env.close());

const STEPS = ["stop", "read", "organization", "bots", "vault", "rooms", "memory", "routines", "finish"];
const preview = (patch: object = {}) => ({
  profile: { id: "work", name: "Acme", running: true, archived: false },
  organization: "Acme",
  bots: [
    { name: "Atlas", slug: "atlas", becomes: "atlas-2" },
    { name: "Beam", slug: "beam", becomes: "beam" },
  ],
  rooms: [{ name: "Standup", becomes: "Standup (Acme)", members: 2 }],
  vault: { items: 3 },
  sharedMemory: true,
  routines: 4,
  size: { bytes: 5 * 1024 * 1024, files: 100, capped: false },
  notes: [{ code: "chats" }, { code: "adopted", name: "mine" }, { code: "model-reset" }, { code: "account" }],
  blockers: [],
  ...patch,
});
const move = (patch: object = {}) => ({
  profileId: "work",
  profileName: "Acme",
  state: "running",
  step: "bots",
  steps: STEPS,
  organization: { id: "org_000000000002", name: "Acme" },
  error: null,
  startedAt: "2026-12-18T10:00:00Z",
  finishedAt: null,
  counts: {
    bots: { done: 1, total: 2 },
    rooms: { done: 0, total: 1 },
    vault: { done: 0, total: 3 },
    routines: { done: 0, total: 0 },
  },
  notes: [{ code: "chats" }],
  canResume: false,
  canUndo: true,
  ...patch,
});

let requests: { method: string; url: string; body: any }[] = [];
let answer: (method: string, url: string, body: any) => Response | undefined = () => undefined;
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  requests.push({ method, url, body });
  return answer(method, url, body) ?? Response.json({});
}) as typeof fetch;

afterEach(async () => {
  await env.unmount();
  requests = [];
  answer = () => undefined;
  mod.useProfileMoves.setState({ moves: null, open: null });
});

const text = () => document.body.textContent ?? "";
const profile = { id: "work", name: "Acme" };
const pane = (onClose = () => {}) => h(mod.ProfileMovePane, { profile, onClose });
/** Time passes inside `act`, so the page's own timers (the typing wait, the polling) settle where React can see them. */
const wait = (ms = 30) => mod.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));

test("before anything starts, the pane says what goes, what stays behind, and how big it is", async () => {
  answer = (method, url) =>
    method === "GET" && url === "/api/profile-moves/work"
      ? Response.json({ move: null, preview: preview() })
      : undefined;
  await env.mount(pane());
  await wait();
  assert.match(text(), /Move Acme to an organization/);
  assert.match(text(), /2 bots/);
  assert.match(text(), /1 room/);
  assert.match(text(), /4 routines/);
  assert.match(text(), /3 vault items/);
  assert.match(text(), /5\.0 MB of files to copy/);
  assert.match(text(), /A new organization is made with the profile's name/, "the three promised points");
  assert.match(text(), /Conversations stay in the profile/);
  assert.match(text(), /mine works in a project folder of your own/);
  const input = document.querySelector<HTMLInputElement>("input.org-input")!;
  assert.equal(input.value, "Acme");
  assert.ok(env.buttonNamed("Move it"), "there is a button to start");
  assert.equal(env.buttonNamed("Move it")!.hasAttribute("disabled"), false);
  assert.deepEqual(
    requests.filter((r) => r.method !== "GET"),
    [],
    "asking what would happen changes nothing",
  );
});

test("routines the profile's engine didn't answer for are said, not counted as none", async () => {
  answer = () =>
    Response.json({ move: null, preview: preview({ routines: null, notes: [{ code: "routines-unreadable" }] }) });
  await env.mount(pane());
  await wait();
  assert.doesNotMatch(text(), /No routines/);
  assert.match(text(), /profile's engine didn't answer/);
  assert.match(text(), /Routines weren't read/);
});

test("a name that is taken is said in place, and the move can't start; the preview is asked again as it is typed", async () => {
  answer = (_method, url) =>
    url.includes("name=Personal")
      ? Response.json({ move: null, preview: preview({ organization: "Personal", blockers: ["name-taken"] }) })
      : Response.json({ move: null, preview: preview() });
  await env.mount(pane());
  await wait();
  await env.typeInto(document.querySelector("input.org-input"), "Personal");
  await wait(450);
  assert.match(document.querySelector(".org-field-error")?.textContent ?? "", /already an organization with this name/);
  assert.equal(document.querySelector("input.org-input")?.getAttribute("aria-invalid"), "true");
  assert.equal(env.buttonNamed("Move it")!.hasAttribute("disabled"), true);
  assert.ok(requests.some((r) => r.url === "/api/profile-moves/work?name=Personal"));
});

test("starting sends the name, then shows the steps; it ends with the way into the new organization", async () => {
  let current: object = move({ state: "running", step: "bots" });
  answer = (method, url, body) => {
    if (method === "POST" && url === "/api/profile-moves/work")
      return Response.json({ move: current }, { status: 202 });
    if (method === "GET" && url === "/api/profile-moves/work") return Response.json({ move: current, preview: null });
    if (url === "/api/profile-moves") return Response.json({ moves: [current] });
    if (url === "/api/organizations") return Response.json({ organizations: [], current: null });
    return body && undefined;
  };
  mod.useOrganizations.setState({ list: [], current: null });
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET" && url === "/api/profile-moves/work" && ++calls === 1)
      return Response.json({ move: null, preview: preview() });
    return original(url, init);
  }) as typeof fetch;
  await env.mount(pane());
  await wait();
  await env.click(env.buttonNamed("Move it"));
  await wait();
  const started = requests.find((r) => r.method === "POST" && r.url === "/api/profile-moves/work");
  assert.deepEqual(started?.body, { name: "Acme" });
  const steps = [...document.querySelectorAll(".org-move-steps li")];
  assert.equal(steps.length, STEPS.length);
  assert.deepEqual(
    steps.map((step) => step.getAttribute("data-state")),
    ["done", "done", "done", "current", "todo", "todo", "todo", "todo", "todo"],
  );
  assert.match(steps[3]!.textContent ?? "", /Copying the bots.*1 of 2/);
  assert.equal(document.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow"), "38");
  assert.ok(env.buttonNamed("Close"), "it goes on without the pane");
  globalThis.fetch = original;
});

test("a finished move says what came, what waits, and offers the new organization, the waiting routines and the way back", async () => {
  mod.useOrganizations.setState({ list: [{ id: "org_000000000002", name: "Acme" }], current: null });
  const done = move({
    state: "done",
    step: "finish",
    finishedAt: "2026-12-18T10:02:00Z",
    canResume: true,
    notes: [{ code: "routines-waiting", count: 4 }, { code: "account" }, { code: "old-environment" }],
  });
  answer = () => Response.json({ move: done, preview: null });
  await env.mount(pane());
  await wait();
  assert.match(text(), /Acme is an organization now/);
  assert.match(text(), /4 routines wait for the organization's AI account/);
  assert.match(text(), /stop that yourself so old routines don't run twice/);
  assert.ok(env.buttonNamed("Open Acme"));
  assert.ok(env.buttonNamed("Bring the waiting routines"));
  assert.ok(env.buttonNamed("Undo the move"));
  assert.equal(document.querySelector(".org-move-steps"), null, "the steps are for while it runs");
});

test("a move that stopped says why in plain words and offers Continue or Undo", async () => {
  answer = () =>
    Response.json({
      move: move({ state: "failed", step: "vault", error: "The Vault was busy.", canResume: true }),
      preview: null,
    });
  await env.mount(pane());
  await wait();
  assert.match(text(), /The move stopped/);
  assert.match(text(), /The Vault was busy\. Nothing was lost: continue it, or undo it\./);
  const steps = [...document.querySelectorAll(".org-move-steps li")].map((step) => step.getAttribute("data-state"));
  assert.equal(steps[4], "stopped");
  assert.ok(env.buttonNamed("Continue"));
  assert.ok(env.buttonNamed("Undo the move"));
  assert.equal(env.buttonNamed(/^Open /), undefined);

  // One that stopped when Kinbot did has no reason of its own.
  answer = () => Response.json({ move: move({ state: "interrupted", step: "bots", canResume: true }), preview: null });
  await env.unmount();
  await env.mount(pane());
  await wait();
  assert.match(text(), /It stopped when Kinbot did/);
});

test("undoing asks first, says what goes and what stays, and then asks the gateway", async () => {
  const done = move({ state: "done", step: "finish", canUndo: true });
  answer = (method, url) => {
    if (method === "POST" && url === "/api/profile-moves/work/undo")
      return Response.json({ move: { ...done, state: "undone" } });
    if (url === "/api/profile-moves/work")
      return Response.json({
        move: requests.some((r) => r.url.endsWith("/undo")) ? null : done,
        preview: requests.some((r) => r.url.endsWith("/undo")) ? preview() : null,
      });
    return Response.json({ moves: [], organizations: [], current: null });
  };
  await env.mount(pane());
  await wait();
  await env.click(env.buttonNamed("Undo the move"));
  assert.match(text(), /Undo the move of Acme\?/);
  assert.match(text(), /the bots go to the trash/);
  assert.match(text(), /What you made in Acme since stays/);
  assert.deepEqual(
    requests.filter((r) => r.method === "POST"),
    [],
    "nothing yet",
  );
  await env.click(env.buttonNamed("Undo it"));
  await wait(60);
  assert.ok(requests.some((r) => r.method === "POST" && r.url === "/api/profile-moves/work/undo"));
  assert.ok(env.buttonNamed("Move it"), "taken back, the profile can be moved again");
});

test("a start the gateway refuses says why and stays where it was", async () => {
  answer = (method, url) =>
    method === "POST"
      ? Response.json({ error: "A profile is being moved. Wait for it to finish." }, { status: 409 })
      : url === "/api/profile-moves/work"
        ? Response.json({ move: null, preview: preview() })
        : undefined;
  await env.mount(pane());
  await wait();
  await env.click(env.buttonNamed("Move it"));
  await wait();
  assert.match(text(), /Couldn't start\. A profile is being moved/);
  assert.ok(env.buttonNamed("Move it"));
});

test("the button on a profile says where it went, and a profile not moved offers the move", async () => {
  mod.useOrganizations.setState({ list: [{ id: "org_000000000002", name: "Acme Labs" }], current: null });
  mod.useProfileMoves.setState({
    moves: {
      work: move({ state: "done" }),
      lab: move({ profileId: "lab", state: "failed", organization: { id: "org_x", name: "Lab" } }),
    },
  });
  await env.mount(h(mod.MoveProfileButton, { profile: { id: "work", name: "Acme" }, onOpen: () => {} }));
  assert.match(text(), /Moved to Acme Labs/);
  await env.unmount();
  await env.mount(h(mod.MoveProfileButton, { profile: { id: "lab", name: "Lab" }, onOpen: () => {} }));
  assert.match(text(), /Stopped at the move to Lab/);
  await env.unmount();
  await env.mount(h(mod.MoveProfileButton, { profile: { id: "other", name: "Other" }, onOpen: () => {} }));
  assert.ok(env.buttonNamed("Move to an organization"));
  assert.equal(env.buttonNamed("Move to an organization")!.hasAttribute("disabled"), false, "the button works now");
});

test("every note, blocker and step has its words in both languages, and the sizes read plainly", () => {
  const notes = [
    "chats",
    "room-history",
    "adopted",
    "other-machine",
    "unreadable-bot",
    "links",
    "room-skipped",
    "room-renamed",
    "discussions",
    "routines-unreadable",
    "routines-paused",
    "routines-waiting",
    "routines-skipped",
    "routines-failed",
    "model-reset",
    "account",
    "old-environment",
  ];
  const blockers = [
    "no-store",
    "name-empty",
    "name-long",
    "name-taken",
    "vault-key",
    "vault-unreadable",
    "rooms-unreadable",
    "running",
    "moved",
  ];
  for (const key of [
    ...notes.map((code) => `org.move.note.${code}`),
    ...blockers.map((code) => `org.move.block.${code}`),
    ...STEPS.map((step) => `org.move.step.${step}`),
  ]) {
    assert.ok(key in EN, `${key} is in the catalog`);
    for (const locale of ["en", "pt-BR"] as Locale[])
      assert.ok(
        translate(locale, key as MessageKey, { name: "X", count: 2, detail: "y" }).length > 0,
        `${key} in ${locale}`,
      );
  }
  assert.match(
    mod.noteText({ code: "links", name: "Atlas", count: 1 }),
    /Atlas: 1 link that points outside its folder wasn't copied/,
  );
  assert.match(
    mod.noteText({ code: "room-renamed", name: "Standup", detail: "Standup (Acme)" }),
    /Standup is called Standup \(Acme\)/,
  );
  assert.equal(mod.sizeText(300), "1 KB");
  assert.equal(mod.sizeText(5 * 1024 * 1024), "5.0 MB");
  assert.equal(mod.sizeText(40 * 1024 * 1024), "40 MB");
  assert.equal(mod.sizeText(3 * 1024 ** 3), "3.0 GB");
  assert.equal(mod.moveProgress({ state: "done", steps: STEPS, step: "finish" }), 1);
  assert.equal(mod.moveProgress({ state: "running", steps: STEPS, step: "stop" }), 0);
  assert.equal(mod.moveProgress({ state: "running", steps: STEPS, step: "finish" }), 1);
});
