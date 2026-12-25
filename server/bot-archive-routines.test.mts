// a Bot's routines in its ZIP: what T3's tasks become, what is left behind and said, what a ZIP's file may
// hold, and the paused import. T3 is a fake client; nothing here needs a gateway.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exportBotArchive, readBotArchive, validateBotArchive, writeBotArchive } from "./bot-archive.mts";
import {
  archivedSchedule,
  exportedRoutines,
  importRoutines,
  parseArchivedRoutines,
  portableRoutines,
  routinesFile,
  ROUTINES_FILE,
} from "./bot-archive-routines.mts";
import { MEMORY_TIDY_TITLE } from "./memory-tidy.mts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const bot = { projectId: "p1", mainThreadId: "main" };
const task = (extra: Record<string, unknown> = {}) => ({
  id: "t1",
  projectId: "p1",
  title: "Morning brief",
  prompt: "Read my calendar and tell me the day.",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] },
  threadId: "main",
  threadMode: "fresh_session",
  modelSelection: { instanceId: "x", model: "y" },
  ...extra,
});

test("a Bot's routines become plain ones: title, prompt, when, where the runs post", () => {
  const { routines, skipped } = portableRoutines([task()], bot);
  assert.deepEqual(routines, [
    {
      title: "Morning brief",
      prompt: "Read my calendar and tell me the day.",
      schedule: { type: "fixed_time", timeOfDay: "08:00", weekdays: [1, 2, 3, 4, 5] },
      threadMode: "fresh_session",
      ownThread: false,
    },
  ]);
  assert.deepEqual(skipped, []);
  assert.equal(
    JSON.stringify(routines).includes("modelSelection"),
    false,
    "the model stays behind: the new Bot has its own",
  );
  assert.equal(JSON.stringify(routines).includes('"t1"'), false, "so do ids");
});

test("only this Bot's routines go, and what can't travel is named, never silently dropped", () => {
  const { routines, skipped } = portableRoutines(
    [
      task({ id: "other", projectId: "p2", title: "Someone else's" }),
      task({ id: "tidy", title: MEMORY_TIDY_TITLE }),
      task({
        id: "hook",
        title: "On every push",
        schedule: { type: "webhook", signature: { header: "x", encoding: "hex", prefix: "", secret: "shh" } },
      }),
      task({ id: "odd", title: "Odd", schedule: { type: "cron", expression: "* * * * *" } }),
      task({ id: "empty", title: "Nothing to say", prompt: "   " }),
      task({
        id: "own",
        title: "Weekly review",
        threadId: "routine-thread",
        threadMode: "continue",
        schedule: { type: "interval", everyMs: 3_600_000 },
      }),
    ],
    bot,
  );
  assert.deepEqual(
    routines.map((routine) => routine.title),
    ["Weekly review"],
  );
  assert.equal(routines[0].ownThread, true, "a routine with a conversation of its own gets a new one");
  assert.equal(skipped.length, 3);
  assert.match(skipped.join("\n"), /On every push.*webhook/);
  assert.equal(
    JSON.stringify(skipped).includes("shh"),
    false,
    "a webhook's secret is never written, not even in the report",
  );
});

test("only the three schedules T3 runs without a webhook are carried, each checked", () => {
  assert.deepEqual(archivedSchedule({ type: "interval", everyMs: 60_000 }), { type: "interval", everyMs: 60_000 });
  assert.equal(
    archivedSchedule({ type: "interval", everyMs: 59_999 }),
    null,
    "under a minute is refused, as the app's own form refuses it",
  );
  assert.deepEqual(archivedSchedule({ type: "fixed_time", timeOfDay: "7:05", weekdays: [3, 1, 1] }), {
    type: "fixed_time",
    timeOfDay: "7:05",
    weekdays: [1, 3],
  });
  assert.deepEqual(archivedSchedule({ type: "once", runAt: "2027-01-01T08:00:00Z" }), {
    type: "once",
    runAt: "2027-01-01T08:00:00Z",
  });
  for (const wrong of [
    null,
    "daily",
    { type: "webhook" },
    { type: "interval", everyMs: 0 },
    { type: "interval", everyMs: 1.5 },
    { type: "fixed_time", timeOfDay: "25:00" },
    { type: "fixed_time", timeOfDay: "08:00", weekdays: [7] },
    { type: "once", runAt: "tomorrow" },
    { type: "once", runAt: "2027-01-01T08:00:00" },
  ])
    assert.equal(archivedSchedule(wrong), null, JSON.stringify(wrong));
});

const refuse = (text: string, pattern: RegExp) =>
  assert.throws(
    () => parseArchivedRoutines(text),
    (error: Error & { status?: number }) => pattern.test(error.message) && error.status === 400,
  );

test("a ZIP's routines file is read field by field, and a bad one is refused whole", () => {
  const { routines } = portableRoutines([task()], bot);
  assert.deepEqual(parseArchivedRoutines(routinesFile(routines)), routines);
  refuse("nope", /Invalid routines\.json/);
  refuse(JSON.stringify({ version: 2, routines: [] }), /Unsupported/);
  refuse(
    JSON.stringify({ version: 1, routines: [{ ...routines[0], schedule: { type: "webhook" } }] }),
    /Invalid routine 1/,
  );
  refuse(JSON.stringify({ version: 1, routines: [{ ...routines[0], threadMode: "elsewhere" }] }), /Invalid routine 1/);
  refuse(
    JSON.stringify({ version: 1, routines: [{ ...routines[0], prompt: "x".repeat(20_001) }] }),
    /Invalid routine 1/,
  );
  refuse(JSON.stringify({ version: 1, routines: Array.from({ length: 51 }, () => routines[0]) }), /at most 50/);
});

test("the routines past the limit stay behind and are named", () => {
  const many = Array.from({ length: 52 }, (_, index) => task({ id: `t${index}`, title: `Routine ${index}` }));
  const { routines, skipped } = portableRoutines(many, bot);
  assert.equal(routines.length, 50);
  assert.equal(skipped.length, 2);
});

test("an import makes each routine paused on the new Bot, in its chat or in a conversation of its own", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const client = {
    call: async (tag: string, payload: Record<string, unknown>) => {
      assert.equal(tag, "scheduledTasks.upsert");
      calls.push(payload);
      return {};
    },
  };
  const { routines } = portableRoutines(
    [
      task(),
      task({ title: "Weekly review", threadId: "routine-thread", threadMode: "continue" }),
      task({ title: "Each time", threadId: null, threadMode: "new_thread" }),
    ],
    bot,
  );
  const model = { instanceId: "codex", model: "gpt" };
  const result = await importRoutines({
    client,
    bot: { projectId: "new-project", mainThreadId: "new-main" },
    routines,
    modelSelection: model,
    runtimeMode: "approval-required",
  });
  assert.deepEqual(result, { imported: 3, failed: [] });
  assert.ok(
    calls.every((call) => call.enabled === false),
    "a prompt nobody here wrote never starts by itself",
  );
  assert.ok(
    calls.every(
      (call) =>
        call.projectId === "new-project" && call.runtimeMode === "approval-required" && call.modelSelection === model,
    ),
  );
  assert.deepEqual(
    calls.map((call) => call.threadId),
    ["new-main", null, null],
  );
  assert.deepEqual(
    calls.map((call) => call.threadMode),
    ["fresh_session", "continue", "new_thread"],
  );
  assert.equal(new Set(calls.map((call) => call.commandId)).size, 3, "each is its own command");
});

test("a routine T3 refuses is named and the others still come in; a Bot with no project imports none", async () => {
  let n = 0;
  const client = {
    call: async () => {
      if (++n === 2) throw new Error("T3 said no");
      return {};
    },
  };
  const { routines } = portableRoutines([task({ title: "A" }), task({ title: "B" }), task({ title: "C" })], bot);
  const result = await importRoutines({
    client,
    bot: { projectId: "p", mainThreadId: "m" },
    routines,
    modelSelection: {},
    runtimeMode: "approval-required",
  });
  assert.equal(result.imported, 2);
  assert.deepEqual(result.failed, ["B: T3 said no"]);
  const none = await importRoutines({
    client,
    bot: { projectId: null, mainThreadId: null },
    routines,
    modelSelection: {},
    runtimeMode: "approval-required",
  });
  assert.equal(none.imported, 0);
  assert.equal(none.failed.length, 3);
});

test("a ZIP round trip keeps the routines, redacts a secret in a prompt, and the preview shows them", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bot-archive-routines-"));
  try {
    await mkdir(path.join(dir, "memory"), { recursive: true });
    await writeFile(path.join(dir, "AGENTS.md"), "Be kind.\n");
    await writeFile(path.join(dir, "memory", "MEMORY.md"), "- likes tea\n");
    const full = {
      name: "Atlas",
      label: "Helper",
      shape: "sphere",
      color: "teal",
      slug: "atlas",
      workspaceRoot: dir,
      adopted: false,
      ...bot,
    } as never;
    const key = `ghp_${"a".repeat(36)}`;
    const portable = portableRoutines(
      [
        task({ prompt: `Check the repo with ${key} and report.` }),
        task({ title: "Hook", schedule: { type: "webhook" } }),
      ],
      bot,
    );
    // Whose its words are goes with them; an archive that doesn't say has somebody's.
    const saysWho = async (writers?: { name: string | null; label: string | null }) =>
      (await validateBotArchive((await exportBotArchive(full, undefined, writers)).bytes)).writers;
    assert.deepEqual(await saysWho({ name: null, label: "Ana" }), { name: null, label: "Ana" });
    assert.deepEqual(await saysWho(), { name: null, label: null }, "the owner's");
    const old = await readBotArchive((await exportBotArchive(full)).bytes);
    const { writers: _none, ...manifest } = JSON.parse(old.get("kinbot-export.json")!.toString());
    old.set("kinbot-export.json", Buffer.from(JSON.stringify(manifest)));
    assert.deepEqual((await validateBotArchive(await writeBotArchive(old))).writers, {
      name: "somebody",
      label: "somebody",
    });
    const { bytes, report } = await exportBotArchive(full, portable);
    assert.ok(report.included.includes(ROUTINES_FILE));
    assert.ok(
      report.excluded.some((line) => /Hook.*webhook/.test(line)),
      "the left-behind webhook is in the report",
    );
    assert.ok(report.warnings.some((line) => /paused/.test(line)));
    const files = await readBotArchive(bytes);
    const text = files.get(ROUTINES_FILE)!.toString();
    assert.equal(text.includes(key), false, "a recognisable secret is redacted like the rest of the archive");
    assert.ok(report.redacted.includes(ROUTINES_FILE));
    const { preview } = await validateBotArchive(bytes);
    assert.equal(preview.routines.length, 1);
    assert.equal(preview.routines[0].title, "Morning brief");
    assert.match(preview.routines[0].prompt, /\[REDACTED\]/);
    // A Bot with no routines carries no routines file and previews none.
    const empty = await exportBotArchive(full, { routines: [], skipped: [] });
    assert.equal((await readBotArchive(empty.bytes)).has(ROUTINES_FILE), false);
    assert.deepEqual((await validateBotArchive(empty.bytes)).preview.routines, []);
    // Without T3's answer the archive still comes out, and says why it has no routines.
    const offline = await exportBotArchive(full, {
      routines: [],
      skipped: [],
      warning: "Routines weren't included: Kinbot's engine didn't answer.",
    });
    assert.ok(offline.report.warnings.some((line) => /Kinbot's engine didn't answer/.test(line)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a routine whose interval is under a minute is left behind and named, not exported", () => {
  const { routines, skipped } = portableRoutines(
    [
      task({ title: "Too often", schedule: { type: "interval", everyMs: 30_000 } }),
      task({ title: "Hourly", schedule: { type: "interval", everyMs: 3_600_000 } }),
    ],
    bot,
  );
  assert.deepEqual(
    routines.map((routine) => routine.title),
    ["Hourly"],
  );
  assert.match(skipped.join("\n"), /Too often.*under a minute/);
});

// A routine's words are redacted one field at a time. Scanning the JSON text instead missed a quoted value (the quotes are
// \" there, so `api_key="…"` slipped through) and ate a backslash of the escaping, which broke the file and the import.
for (const [name, prompt, secret] of [
  ["a quoted credential", 'Log in with api_key="supersecretvalue1" and report.', "supersecretvalue1"],
  ["a quoted assignment inside a quote", 'The page says "password=abcdefgh" exactly.', "abcdefgh"],
  ["a plain token and a key block", `Use ghp_${"b".repeat(36)} then stop.`, "b".repeat(36)],
] as const)
  test(`${name} in a routine is redacted and the ZIP still imports`, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bot-archive-redact-"));
    try {
      await mkdir(path.join(dir, "memory"), { recursive: true });
      await writeFile(path.join(dir, "AGENTS.md"), "Be kind.\n");
      await writeFile(path.join(dir, "memory", "MEMORY.md"), "- likes tea\n");
      const full = {
        name: "Atlas",
        label: "Helper",
        shape: "sphere",
        color: "teal",
        slug: "atlas",
        workspaceRoot: dir,
        adopted: false,
        ...bot,
      } as never;
      const portable = portableRoutines([task({ title: `Brief ${name}`, prompt })], bot);
      const { bytes, report } = await exportBotArchive(full, portable);
      const text = (await readBotArchive(bytes)).get(ROUTINES_FILE)!.toString();
      assert.equal(text.includes(secret), false, "the secret is not in the file");
      assert.ok(report.redacted.includes(ROUTINES_FILE), "and the report says the file was redacted");
      JSON.parse(text); // still valid JSON: the escaping was not touched
      const { preview } = await validateBotArchive(bytes); // the import does not fail with "Invalid routines.json"
      assert.equal(preview.routines.length, 1);
      assert.match(preview.routines[0].prompt, /\[REDACTED\]/);
      assert.equal(preview.routines[0].prompt.includes(secret), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

// Hiding a 6 to 9 character value adds characters (`[REDACTED]` is 10), so text at an import limit can end up over it after
// the export's redaction. An export must never write a ZIP its own import refuses.
async function inBotDir<T>(
  run: (full: never, dir: string) => Promise<T>,
  files: { instructions?: string; memory?: string; label?: string; name?: string } = {},
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "bot-archive-limit-"));
  try {
    await mkdir(path.join(dir, "memory"), { recursive: true });
    await writeFile(path.join(dir, "AGENTS.md"), files.instructions ?? "Be kind.\n");
    await writeFile(path.join(dir, "memory", "MEMORY.md"), files.memory ?? "- likes tea\n");
    const full = {
      name: files.name ?? "Atlas",
      label: files.label ?? "Helper",
      shape: "sphere",
      color: "teal",
      slug: "atlas",
      workspaceRoot: dir,
      adopted: false,
      ...bot,
    } as never;
    return await run(full, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
// 11 characters, with the space the pattern needs before a name; the 6-character value becomes the 10-character `[REDACTED]`: +4
const SECRET_TAIL = " pwd=abcdef";

test("a routine that no longer fits an import once its secret is hidden is left out and named; the rest still travel", async () => {
  await inBotDir(async (full) => {
    const fits = "x".repeat(19_996 - SECRET_TAIL.length) + SECRET_TAIL; // 19,996 -> exactly 20,000 after
    const over = "x".repeat(19_997 - SECRET_TAIL.length) + SECRET_TAIL; // 19,997 -> 20,001 after
    assert.equal(fits.length, 19_996);
    assert.equal(over.length, 19_997);
    const portable = portableRoutines(
      [
        task({ title: "Exactly fits", prompt: fits }),
        task({ title: "One too long", prompt: over }),
        task({ title: "Short" }),
      ],
      bot,
    );
    assert.equal(portable.routines.length, 3, "all three are within the limit before redaction");
    const { bytes, report } = await exportBotArchive(full, portable);
    const { preview } = await validateBotArchive(bytes); // the import takes what the export wrote
    assert.deepEqual(
      preview.routines.map((routine) => routine.title),
      ["Exactly fits", "Short"],
    );
    assert.equal(preview.routines[0].prompt.length, 20_000);
    assert.match(report.excluded.join("\n"), /Routine "One too long" \(too long once its secrets are hidden\)/);
  });
});

test("a routine's title is held to the title limit after redaction too, and a lone routine left out leaves no routines file", async () => {
  await inBotDir(async (full) => {
    const wide = "t".repeat(200 - SECRET_TAIL.length) + SECRET_TAIL; // 200 here: the title limit; 204 after
    const { routines } = portableRoutines([task({ title: wide })], bot);
    assert.equal(routines.length, 1);
    const { bytes, report } = await exportBotArchive(full, { routines, skipped: [] });
    assert.equal(
      (await readBotArchive(bytes)).has(ROUTINES_FILE),
      false,
      "no routines.json for a routine that was left out",
    );
    assert.equal((await validateBotArchive(bytes)).preview.routines.length, 0);
    assert.match(report.excluded.join("\n"), /too long once its secrets are hidden/);
  });
});

test("instructions or memory at the import limit are refused by the export, not written as a ZIP the import refuses", async () => {
  await inBotDir(
    async (full) => {
      await assert.rejects(
        exportBotArchive(full),
        (error: Error & { status?: number }) =>
          error.status === 400 &&
          /Instructions exceed the supported import limit once secrets are hidden/.test(error.message),
      );
    },
    { instructions: "x".repeat(12_000 - SECRET_TAIL.length) + SECRET_TAIL }, // 12,000: passes the check before redaction, 12,004 after
  );
  await inBotDir(
    async (full) => {
      await assert.rejects(
        exportBotArchive(full),
        (error: Error & { status?: number }) =>
          error.status === 400 &&
          /Memory exceeds the supported import limit once secrets are hidden/.test(error.message),
      );
    },
    { memory: "m".repeat(1024 * 1024 - SECRET_TAIL.length) + SECRET_TAIL },
  );
  await inBotDir(
    async (full) => {
      const { bytes } = await exportBotArchive(full); // just under: it goes
      assert.equal(
        (await validateBotArchive(bytes)).preview.instructions.length,
        12_000,
        "exactly the limit, and the import takes it",
      );
    },
    { instructions: "x".repeat(11_996 - SECRET_TAIL.length) + SECRET_TAIL }, // 11,996 -> 12,000 after
  );
});

test("the Bot's own definition is redacted field by field: a quote in the label can't break bot.json or the import", async () => {
  await inBotDir(
    async (full) => {
      const { bytes, report } = await exportBotArchive(full);
      const text = (await readBotArchive(bytes)).get(".bot/bot.json")!.toString();
      assert.equal(text.includes("abcdefgh"), false, "the secret is not in the file");
      const parsed = JSON.parse(text); // still valid JSON: scanning the text turned this label into a broken file
      assert.equal(parsed.label, 'my password=[REDACTED]"');
      assert.ok(report.redacted.includes(".bot/bot.json"), "and the report says so");
      const { preview } = await validateBotArchive(bytes); // the import doesn't fail with "Invalid .bot/bot.json"
      assert.equal(preview.label, 'my password=[REDACTED]"');
    },
    { label: 'my password=abcdefgh"' },
  );
  await inBotDir(
    async (full) => {
      const { bytes } = await exportBotArchive(full);
      const { preview } = await validateBotArchive(bytes);
      assert.ok(preview.name.length <= 100, "a name that grows is cut to what an import takes");
    },
    { name: "n".repeat(100 - SECRET_TAIL.length) + SECRET_TAIL },
  );
  await inBotDir(async (full) => {
    const { report } = await exportBotArchive(full);
    assert.equal(report.redacted.includes(".bot/bot.json"), false, "nothing to hide, nothing reported");
  });
});

// (#89) An adopted Bot's project is the person's own; the routines they made there are not the Bot's to carry.
test("an adopted Bot exports only its own routines, never the ones the person made in that project", async () => {
  const { routineOwner } = await import("./routine-alerts.mts");
  const adopted = { slug: "ops", projectId: "p1", mainThreadId: "main", adopted: true };
  const records: Record<string, { bot: string }> = { linked: { bot: "ops" } };
  const ownerOf = async (routine: { id?: string; projectId?: string | null; threadId?: string | null }) =>
    routineOwner(routine, [adopted], (routine.id && records[routine.id]) || null);
  const tasks = [
    task({ id: "chat", title: "In the Bot's chat" }),
    task({ id: "linked", title: "Linked to the Bot", threadId: "own-thread", threadMode: "continue" }),
    task({ id: "person", title: "The person's own", threadId: "their-thread", threadMode: "continue" }),
    task({ id: "fresh", title: "New thread each run, nobody's", threadId: null, threadMode: "new_thread" }),
    task({ id: "elsewhere", projectId: "p2", title: "Another project" }),
  ];
  const { routines } = await exportedRoutines(tasks, adopted, ownerOf);
  assert.deepEqual(
    routines.map((routine) => routine.title),
    ["In the Bot's chat", "Linked to the Bot"],
  );
  // A Bot in a project Kinbot made for it carries every routine there, as before.
  const made = { slug: "ops", projectId: "p1", mainThreadId: "main", adopted: false };
  const all = await exportedRoutines(tasks, made, async () => {
    throw new Error("a made Bot's project needs no owner lookup");
  });
  assert.deepEqual(
    all.routines.map((routine) => routine.title),
    ["In the Bot's chat", "Linked to the Bot", "The person's own", "New thread each run, nobody's"],
  );
});
