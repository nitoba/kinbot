// "Ask me first". A request waits for the owner; approving makes the bot through the owner's New bot path and tells the bot that
// asked, declining tells it too, and neither can happen twice.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createHelperRequests, summarize } from "./helper-requests.mts";

function world(
  t: TestContext,
  over: {
    create?: (input: any, origin: any) => Promise<{ slug: string; name: string }>;
    notify?: (slug: string, text: string) => Promise<void>;
    creator?: boolean;
  } = {},
) {
  const dir = mkdtempSync(path.join(tmpdir(), "helper-requests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "helper-requests.json");
  const log = {
    made: [] as { input: any; origin: any }[],
    told: [] as { slug: string; text: string }[],
    audit: [] as any[],
    changes: 0,
    lines: [] as string[],
  };
  let ids = 0;
  const requests = createHelperRequests({
    file,
    getBot: async (slug) => (slug === "alpha" && over.creator !== false ? { slug, name: "Alpha" } : null),
    create:
      over.create ??
      (async (input, origin) => {
        log.made.push({ input, origin });
        return { slug: `helper-${log.made.length}`, name: input.name };
      }),
    audit: (entry) => log.audit.push(entry),
    notify: over.notify ?? (async (slug, text) => void log.told.push({ slug, text })),
    onChange: () => void (log.changes += 1),
    now: () => new Date("2026-12-10T12:00:00Z"),
    newId: () => `req-${++ids}`,
    log: (line) => log.lines.push(line),
  });
  return { requests, log, file };
}
const alpha = { slug: "alpha", name: "Alpha" };
const input = { name: "Invoices", label: "Checks invoices", section: null, instructions: "Check them." };

test("a request waits in a file the gateway writes, with who asked and what", async (t) => {
  const { requests, log, file } = world(t);
  const request = await requests.ask(alpha, input, "Start with March");
  assert.equal(request.id, "req-1");
  assert.deepEqual((await requests.pending()).map(summarize), [
    {
      id: "req-1",
      creator: alpha,
      name: "Invoices",
      label: "Checks invoices",
      brief: "Start with March",
      instructions: "Check them.",
      createdAt: "2026-12-10T12:00:00.000Z",
    },
  ]);
  assert.equal(await requests.used("alpha", () => 0), 1);
  assert.equal(await requests.used("beta", () => 0), 0);
  assert.equal(await requests.used("alpha", () => 2), 3, "made ones and waiting ones add up");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).requests.length, 1, "kept on disk, so a restart doesn't lose it");
  assert.equal(log.made.length, 0, "nothing is made until the owner answers");
  assert.deepEqual(
    log.audit.map((row) => [row.action, row.status]),
    [["bot_create_asked", "ok"]],
  );
  assert.equal(log.changes, 1);
});

test("Approve: the bot is made the owner's way, the request is gone, and the bot is told", async (t) => {
  const { requests, log } = world(t);
  const { id } = await requests.ask(alpha, input, "Start with March");
  const made = await requests.approve(id);
  assert.deepEqual(made, { slug: "helper-1", name: "Invoices" });
  assert.deepEqual(log.made, [{ input, origin: { createdBy: "Alpha (bot alpha)", brief: "Start with March" } }]);
  assert.deepEqual(await requests.pending(), []);
  assert.deepEqual(log.told, [
    {
      slug: "alpha",
      text: 'Kinbot: your owner approved the helper bot "Invoices". It is ready as bot helper-1 and has your brief.',
    },
  ]);
  assert.deepEqual(log.audit.at(-1), {
    botSlug: "alpha",
    action: "bot_create",
    target: "helper-1",
    status: "ok",
    details: { id, approved: true, name: "Invoices" },
  });
  assert.equal(log.changes, 2);
});

test("Decline: nothing is made, the request is gone, and the bot is told", async (t) => {
  const { requests, log } = world(t);
  const { id } = await requests.ask(alpha, input);
  await requests.decline(id);
  assert.equal(log.made.length, 0);
  assert.deepEqual(await requests.pending(), []);
  assert.equal(log.told.length, 1);
  assert.match(log.told[0]!.text, /your owner declined the helper bot "Invoices"/);
  assert.deepEqual(log.audit.at(-1), {
    botSlug: "alpha",
    action: "bot_create_declined",
    target: "Invoices",
    status: "denied",
    details: { id },
  });
});

test("an answered request can't be answered again, even by two answers at once", async (t) => {
  const { requests, log } = world(t);
  const { id } = await requests.ask(alpha, input);
  const answers = await Promise.allSettled([requests.approve(id), requests.approve(id), requests.decline(id)]);
  assert.deepEqual(
    answers.map((answer) => answer.status),
    ["fulfilled", "rejected", "rejected"],
  );
  assert.match((answers[1] as PromiseRejectedResult).reason.message, /already answered/);
  assert.equal((answers[1] as PromiseRejectedResult).reason.status, 404);
  assert.equal(log.made.length, 1, "one bot, not two");
  await assert.rejects(requests.decline("never-existed"), { status: 404 });
});

test("a bot that is gone has no helper made; the request is cleared", async (t) => {
  const { requests, log } = world(t, { creator: false });
  const { id } = await requests.ask(alpha, input);
  await assert.rejects(requests.approve(id), { status: 409 });
  assert.equal(log.made.length, 0);
  assert.deepEqual(await requests.pending(), []);
});

test("a bot that can't be made is cleared, the bot is told why, and the owner sees the error", async (t) => {
  const { requests, log } = world(t, {
    create: async () => {
      throw Object.assign(new Error("Instructions are limited to 50,000 characters."), { status: 400 });
    },
  });
  const { id } = await requests.ask(alpha, input);
  await assert.rejects(requests.approve(id), { status: 400, message: /Instructions are limited/ });
  assert.deepEqual(await requests.pending(), []);
  assert.match(log.told[0]!.text, /approved "Invoices", but it couldn't be made: Instructions are limited/);
  assert.deepEqual(log.audit.at(-1)!.status, "denied");
});

test("a bot that can't be told doesn't undo the answer", async (t) => {
  const { requests, log } = world(t, {
    notify: async () => {
      throw new Error("T3 is not answering");
    },
  });
  const { id } = await requests.ask(alpha, input);
  const made = await requests.approve(id);
  assert.equal(made.slug, "helper-1");
  assert.deepEqual(await requests.pending(), []);
  assert.match(log.lines.join("\n"), /couldn't tell alpha: T3 is not answering/);
});

test("a requests file that can't be read is an error, never an empty list", async (t) => {
  const { requests, file } = world(t);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, "{ not json");
  await assert.rejects(requests.pending(), /couldn't read/);
});

// The cap counts the bots a bot made and the requests waiting on the owner. An approval makes the bot, writes its audit row and only then
// drops the request, so a count that read the two at different moments could see neither: the bot would not count at all.
test("a count taken while an approval runs never misses the bot being made", async (t) => {
  for (let round = 0; round < 25; round += 1) {
    const rows: string[] = [];
    const { requests } = world(t, {
      create: async (inputForBot, origin) => {
        await new Promise((resolve) => setImmediate(resolve)); // the bot takes a moment to make
        rows.push("made");
        return { slug: "helper-x", name: inputForBot.name };
      },
    });
    const { id } = await requests.ask(alpha, input);
    const made = () => rows.length;
    const counts = await Promise.all([
      requests.used("alpha", made),
      requests.approve(id),
      requests.used("alpha", made),
      requests.used("alpha", made),
    ]);
    assert.deepEqual([counts[0], counts[2], counts[3]], [1, 1, 1], `round ${round}: one bot, never none and never two`);
  }
});
