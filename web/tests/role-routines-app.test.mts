// The Routines page of somebody whose role manages routines, through the whole app: the owner's page over what the gateway lists,
// asking only the organization's routes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asked, button, changeRole, click, O, open, page, permits, text, type } from "./role-app.mts";

const bot = { slug: "fin", name: "Fin", color: "teal", shape: "sphere", material: null, avatarImage: null };
const routine = (id: string, extra: object = {}) => ({
  id,
  bot: "fin",
  title: `Title ${id}`,
  prompt: "Resuma o dia",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "9:00" },
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: null,
  runCount: 0,
  author: { name: "Ana", you: true, paused: null },
  room: null,
  mayChange: true,
  mayDelete: true,
  ownerPaused: false,
  ...extra,
});
let list: any[] = [];
function serve(extra: (call: { method: string; path: string; body: any }) => Response | undefined = () => undefined) {
  page.answer = (call) =>
    extra(call) ??
    (call.method === "GET" && call.path === `${O}/routines`
      ? Response.json({ zone: null, routines: list, bots: [bot], faces: [bot], hidden: 2, health: {} })
      : undefined);
}

const field = (selector: string) => document.querySelector(`.routine-editor ${selector}`);

test("without Routines in the role there is no entry, and its address is Not found", async () => {
  page.permissions = permits(["usage"]);
  await open("?page=routines");
  assert.equal(button("Routines"), undefined);
  assert.ok(document.querySelector("[data-testid=not-found]"));
  assert.deepEqual(asked(), []);
});

test("the page lists what the role reaches, counts the rest, and asks nothing of the owner's", async () => {
  page.permissions = permits(["routines"]);
  list = [routine("a"), routine("b", { author: { name: "Bia", you: false, paused: null } })];
  serve();
  await open();
  await click(button("Routines"));
  assert.match(text(), /Title a/);
  assert.match(text(), /There are 2 more routines your role doesn't reach/);
  assert.doesNotMatch(text(), /T3/, "nobody is told of T3");
  for (const absent of ["More options", "Only call the AI", "Something happens", "awake", "Send a notification"])
    assert.ok(!text().includes(absent), absent);
  assert.equal(document.querySelector(".week-open"), null);
  assert.deepEqual([...new Set(asked())], ["GET /routines"]);
});

test("a new routine is sent whole; a change sends only what changed, so a new name doesn't take it over", async () => {
  page.permissions = permits(["routines"]);
  list = [];
  const sent: { method: string; path: string; body: any }[] = [];
  serve((call) => {
    if (call.method === "GET") return undefined;
    sent.push(call);
    const saved = routine("made", call.body);
    list = [saved];
    return Response.json({ routine: saved }, { status: call.method === "POST" ? 201 : 200 });
  });
  await open("?page=routines");
  await click(button("New routine"));
  await type(field("input[id$=-title]"), "Resumo");
  await type(field("textarea"), "Resuma o dia");
  await click(button("Create routine") ?? document.querySelector(".routine-save"));
  assert.equal(sent.length, 1, text());
  assert.equal(sent[0]!.method, "POST");
  assert.deepEqual(Object.keys(sent[0]!.body).toSorted(), ["bot", "prompt", "schedule", "title"]);
  await type(field("input[id$=-title]"), "Resumo do dia");
  await click(document.querySelector(".routine-save"));
  assert.deepEqual([sent[1]!.method, sent[1]!.body], ["PATCH", { title: "Resumo do dia" }]);
});

test("one in a room only read can't be changed, and the owner's has no way to be deleted", async () => {
  page.permissions = permits(["routines"]);
  list = [
    routine("read", { room: { id: "r", name: "Fechamento" }, mayChange: false, mayDelete: false, author: null }),
    routine("owners", { room: { id: "r2", name: "Financeiro" }, author: null, mayDelete: false }),
    // Changed by this person, and the server owner's before that.
    routine("taken", { room: { id: "r2", name: "Financeiro" }, mayDelete: false }),
    routine("asleep", {
      room: { id: "r2", name: "Financeiro" },
      author: null,
      mayDelete: false,
      enabled: false,
      ownerPaused: true,
    }),
  ];
  serve();
  await open("?page=routines");
  await click(button(/Title read/));
  assert.match(text(), /It answers in Fechamento, a room you read but don't write in/);
  assert.equal(document.querySelector<HTMLButtonElement>(".routine-run")!.disabled, true);
  assert.ok(!document.querySelector(".routine-trash"));
  await click(button(/Title owners/));
  assert.match(text(), /The server owner's routine/);
  assert.ok(!document.querySelector(".routine-trash"));
  assert.equal(document.querySelector<HTMLButtonElement>(".routine-run")!.disabled, false);
  await click(button(/Title taken/));
  assert.ok(!document.querySelector(".routine-trash"));
  await click(button(/Title asleep/));
  assert.equal(
    document.querySelector<HTMLButtonElement>(".routine-run")!.disabled,
    true,
    "nor run while they paused it",
  );
});

test("a refusal is said in words, and the form stays", async () => {
  page.permissions = permits(["routines"]);
  list = [routine("a")];
  serve((call) =>
    call.path.endsWith("/run") ? Response.json({ error: "x", code: "spend-limit" }, { status: 429 }) : undefined,
  );
  await open("?page=routines");
  await click(button(/Title a/));
  await click(document.querySelector(".routine-run"));
  assert.match(text(), /You've reached this month's limit/);
  assert.ok(document.querySelector(".routine-editor textarea"));
});

test("the history shows what each run answered and opens no conversation", async () => {
  page.permissions = permits(["routines"]);
  list = [routine("a", { runCount: 1, lastRunAt: new Date().toISOString() })];
  serve((call) =>
    call.path.endsWith("/a/history")
      ? Response.json({
          rows: [
            {
              id: "e1",
              taskId: "a",
              at: new Date().toISOString(),
              status: "completed",
              trigger: "scheduled",
              threadId: null,
              runId: "r1",
              source: "execution",
              state: "ok",
            },
          ],
          observingSince: new Date().toISOString(),
          incomplete: false,
          observing: true,
          answers: { r1: "Entraram **3** notas" },
        })
      : undefined,
  );
  await open("?page=routines");
  await click(button(/Title a/));
  await click([...document.querySelectorAll("[role=tab]")][1]);
  assert.match(document.querySelector(".run-answer")?.textContent ?? "", /Entraram 3 notas/);
  assert.equal(document.querySelector(".run-row-open"), null);
});

test("Routines taken from the role while the page is open: it says so at once, and nothing of it is left", async () => {
  page.permissions = permits(["routines"]);
  list = [routine("a")];
  serve();
  await open("?page=routines");
  assert.match(text(), /Title a/);
  await changeRole(permits(["usage"]));
  assert.ok(document.querySelector("[data-testid=right-gone]"));
  assert.match(text(), /Your role no longer has this/);
  assert.doesNotMatch(text(), /Title a/);
  assert.equal(button("Routines"), undefined);
});
