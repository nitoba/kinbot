// The new bot's templates (issue #287, lib/kinbot/everydayBots.ts): the everyday ones come first and the technical ones apart,
// every one has its words in both languages and two routines, a taken name gets a number, and the routines are made paused.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("everyday-bots", (path) =>
  [
    `export * from ${path("lib/kinbot/everydayBots.ts")};`,
    `export { initialDraft } from ${path("lib/kinbot/newBot.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { BOT_TEMPLATES, templatesIn, freeName, templateDraft, addTemplateRoutines, initialDraft, t3, setLocale } =
  env.mod as any;
after(() => env.close());

test("Everyday holds Home, Money, Health, Travel, Studies and My day; the technical ones are For coders", () => {
  assert.deepEqual(
    templatesIn("everyday").map((entry: any) => entry.name),
    ["Home", "Money", "Health", "Travel", "Studies", "My day"],
  );
  assert.deepEqual(
    templatesIn("coders").map((entry: any) => entry.name),
    ["Code reviewer", "Server watch"],
  );
});

test("every template has its words and two routines, in English and in Portuguese", () => {
  for (const locale of ["en", "pt-BR"]) {
    setLocale(locale);
    for (const entry of BOT_TEMPLATES) {
      for (const word of [entry.name, entry.sub, entry.instructions])
        assert.ok(word && !word.startsWith("botTemplate."));
      assert.equal(entry.routines.length, 2, entry.id);
      for (const item of entry.routines) {
        assert.ok(item.title && !item.title.startsWith("botTemplate."), item.id);
        assert.ok(item.prompt.length > 20, item.id);
      }
    }
  }
  setLocale("pt-BR");
  assert.deepEqual(
    templatesIn("everyday").map((entry: any) => entry.name),
    ["Casa", "Dinheiro", "Saúde", "Viagem", "Estudos", "Meu dia"],
  );
  assert.equal(templatesIn("coders")[0].name, "Revisor de código");
  setLocale("en");
});

test("a template's name already taken gets the next number", () => {
  assert.equal(freeName("Home", {}), "Home");
  assert.equal(freeName("Home", { a: { name: "home" }, b: { name: "Home 2" } }), "Home 3");
  const draft = templateDraft(BOT_TEMPLATES[0], initialDraft({ instanceId: "x", model: "y" }), { a: { name: "Home" } });
  assert.equal(draft.name, "Home 2");
  assert.equal(draft.customRole, "Bills, groceries and the family calendar.");
  assert.deepEqual(draft.model, { instanceId: "x", model: "y" });
  assert.equal(draft.avatar.shape, "dome");
});

test("the routines are made paused, on the bot's project and model; one that fails is counted", async () => {
  const calls: any[] = [];
  const real = t3.call;
  t3.call = async (tag: string, payload: any) => {
    calls.push({ tag, payload });
    return { task: { id: `task-${calls.length}`, ...payload, runCount: 0, nextRunAt: null } };
  };
  const bot = {
    slug: "home",
    name: "Home",
    projectId: "project",
    mainThreadId: "thread",
    model: { instanceId: "x", model: "y" },
  };
  const home = BOT_TEMPLATES.find((entry: any) => entry.id === "home");
  assert.equal(await addTemplateRoutines(home, bot), 0);
  assert.deepEqual(
    calls.map((call) => [call.tag, call.payload.title, call.payload.enabled, call.payload.schedule]),
    [
      ["scheduledTasks.upsert", "Bills due", false, { type: "fixed_time", timeOfDay: "09:00", weekdays: [1] }],
      ["scheduledTasks.upsert", "Groceries", false, { type: "fixed_time", timeOfDay: "09:00", weekdays: [6] }],
    ],
  );
  assert.ok(calls.every((call) => call.payload.projectId === "project"));
  t3.call = async () => {
    throw new Error("T3 is away");
  };
  assert.equal(await addTemplateRoutines(home, bot), 2);
  t3.call = real;
});
