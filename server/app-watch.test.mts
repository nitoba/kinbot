import assert from "node:assert/strict";
import { test } from "node:test";
import { AppWatchError, createAppWatch, itemsText, mailQuery, type AppWatchDeps } from "./app-watch.mts";
import type { AppTrigger } from "../shared/routine-triggers.mts";

const MIN = 60_000;
const NOW = Date.parse("2026-12-09T14:00:00.000Z");
const mail: AppTrigger = { kind: "app", source: "mail", app: "gmail", account: "acc-1", conditions: [] };
const calendar = (more: Partial<AppTrigger>): AppTrigger => ({
  kind: "app",
  source: "calendar",
  app: "google-calendar",
  account: "acc-2",
  conditions: [],
  ...more,
});
type Message = {
  id: string;
  at: number;
  subject?: string;
  labels?: string[];
  from?: string;
  replyTo?: string;
  auto?: string;
};

/** Executor with a Gmail and a calendar, as its `call` answers. */
function world() {
  const it = {
    now: NOW,
    mailbox: [] as Message[],
    events: [] as Record<string, unknown>[],
    level: "yes" as "yes" | "no" | "unknown",
    signIn: "saved" as "saved" | "reconnect",
    status: "completed",
    /** What the app answers instead, for one that changed. */
    odd: undefined as unknown,
    mailTools: ["MessagesList", "MessagesGet", "MessagesSend"].map((name) => `api.users.gmailUsers${name}`),
    mailName: "contas@empresa.test",
    broken: [] as string[],
    unlisted: false,
    /** How long a message takes to be read. */
    slowRead: (_id: string) => 0,
    calls: [] as { path: string; accountId?: string; input: any }[],
  };
  const answer = (path: string, input: any): unknown => {
    if (it.odd !== undefined) return it.odd;
    if (path.endsWith("GetProfile")) return { emailAddress: "Contas@Empresa.test" };
    const sent = /rfc822msgid:(\S+)/.exec(input.query?.q ?? "")?.[1];
    if (sent) return { messages: it.mailbox.filter((one) => one.id === sent).map(({ id }) => ({ id })) };
    if (path.endsWith("MessagesList")) {
      const after = Number(/after:(\d+)/.exec(input.query.q)![1]) * 1000;
      const from = Number(input.query.pageToken ?? 0);
      const all = it.mailbox.filter((one) => one.at >= after).toSorted((a, b) => b.at - a.at);
      return {
        messages: all.slice(from, from + input.query.maxResults).map(({ id }) => ({ id })),
        resultSizeEstimate: all.length,
        ...(all.length > from + input.query.maxResults ? { nextPageToken: String(from + input.query.maxResults) } : {}),
      };
    }
    if (path.endsWith("MessagesGet")) {
      const one = it.mailbox.find(({ id }) => id === input.path.id)!;
      return {
        id: one.id,
        internalDate: String(one.at),
        labelIds: one.labels ?? ["INBOX"],
        snippet: "Vence dia 10 &amp; mais\u200b",
        payload: {
          headers: [
            { name: "Subject", value: one.subject ?? one.id },
            { name: "From", value: one.from ?? "AWS <a@aws.test>" },
            ...(one.replyTo ? [{ name: "In-Reply-To", value: `<${one.replyTo}>` }] : []),
            ...(one.auto ? [{ name: "Auto-Submitted", value: one.auto }] : []),
          ],
        },
      };
    }
    return { items: it.events };
  };
  const app = (id: string, slug: string, account: { id: string; name: string }) => ({
    id,
    slug,
    name: slug,
    status: "connected" as const,
    requirements: [
      {
        id: "service",
        scope: "user" as const,
        name: slug,
        cardinality: "many" as const,
        accounts: [{ ...account, linked: true, signIn: it.signIn }],
      },
    ],
  });
  const deps: AppWatchDeps = {
    executor: () => ({
      key: "one",
      apps: async () => [
        app("app-1", "gmail", { id: "acc-1", name: it.mailName }),
        app("app-2", "google-calendar", { id: "acc-2", name: "Trabalho" }),
        app("app-3", "github", { id: "acc-3", name: "dev" }),
      ],
      tools: async (id) => {
        if (it.unlisted) throw new Error("away");
        return (
          {
            "app-1": it.mailTools,
            "app-2": ["api.events.calendarEventsList"],
            "app-3": ["issues.list"],
          } as Record<string, string[]>
        )[id]!.map((name) => ({ name }));
      },
    }),
    mayRead: async () => it.level,
    request: async (_slug, { body }) => {
      const message = body ? JSON.parse(body) : {};
      let result: unknown = { protocolVersion: "2025-06-18" };
      if (message.method === "tools/call") {
        assert.equal(message.params.name, "call");
        const { path, input } = message.params.arguments.calls;
        it.calls.push({ path, ...input });
        const lost = it.broken.includes(input.input.path?.id);
        const wait = input.input.path?.id ? it.slowRead(input.input.path.id) : 0;
        if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
        result = {
          structuredContent: {
            status: it.status,
            execution: { ok: true, value: { ok: !lost, value: lost ? null : answer(path, input.input) } },
          },
        };
      }
      return {
        response: new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), {
          headers: { "content-type": "application/json", "mcp-session-id": "s" },
        }),
        done: () => {},
      };
    },
    now: () => it.now,
  };
  return { it, watch: createAppWatch(deps) };
}
const armed = { armedAt: NOW, busy: [] };

test("only Gmail and Google Calendar are offered, by the tools they have", async () => {
  const { watch } = world();
  assert.deepEqual(
    (await watch.accounts("atlas")).map(({ source, accountName, state }) => [source, accountName, state]),
    [
      ["mail", "contas@empresa.test", "ok"],
      ["calendar", "Trabalho", "ok"],
    ],
  );
});

test("an e-mail that came after the routine was turned on is found once, and one from before never", async () => {
  const { it, watch } = world();
  it.mailbox = [{ id: "old", at: NOW - MIN }];
  let state = await watch.begin("atlas", mail);
  it.now += 5 * MIN;
  it.mailbox.push({ id: "new", at: NOW + MIN, subject: "Boleto\r\nAWS\u202e" });
  const first = await watch.look("atlas", mail, state, armed);
  assert.deepEqual(
    first.items.map((item) => [item.id, item.title, item.text]),
    [["new", "Boleto AWS", "Vence dia 10 & mais"]],
  );
  state = first.state;
  it.now += 5 * MIN;
  assert.deepEqual((await watch.look("atlas", mail, state, armed)).items, []);
  // One Gmail lists late, with a time from before the last look.
  it.mailbox.push({ id: "late", at: NOW + 2 * MIN });
  assert.deepEqual(
    (await watch.look("atlas", mail, state, armed)).items.map(({ id }) => id),
    ["late"],
  );
  assert.ok(it.calls.every((call) => !/Send|Delete|Modify/i.test(call.path)));
  assert.equal(it.calls[0]!.accountId, "acc-1");
  assert.equal(it.calls[0]!.path, 'tools["gmail"].api.users.gmailUsersMessagesList');
});

test("what the account itself sent never counts, so a routine can't start itself with its own e-mail", async () => {
  const { it, watch } = world();
  const state = await watch.begin("atlas", mail);
  it.now += 5 * MIN;
  it.mailbox = [{ id: "own", at: NOW + MIN, labels: ["SENT", "INBOX"] }];
  assert.deepEqual((await watch.look("atlas", mail, state, armed)).items, []);
  const { q } = it.calls.at(-2)!.input.query;
  assert.match(q, /-in:sent/);
  assert.match(q, /-from:me -from:contas@empresa\.test/);
  // Nor what another account connected here sent, whatever Gmail made of the search.
  it.mailbox = [{ id: "other", at: NOW + MIN, from: "Contas <CONTAS@empresa.test>" }];
  assert.deepEqual((await watch.look("atlas", mail, state, armed)).items, []);
});

test("many at once are read whole, and what doesn't fit is found by the next look", async () => {
  const { it, watch } = world();
  let state = await watch.begin("atlas", mail);
  it.now += 5 * MIN;
  it.mailbox = Array.from({ length: 1_230 }, (_, n) => ({ id: `m${n}`, at: NOW + n * 100 }));
  const found = new Set<string>();
  for (let n = 0; n < 14; n++) {
    const looked = await watch.look("atlas", mail, state, armed);
    for (const { id } of looked.items) {
      assert.ok(!found.has(id));
      found.add(id);
    }
    state = looked.state;
    it.now += MIN;
  }
  assert.equal(found.size, 1_230, "none is left out, however many came");
});

const conditions = (list: AppTrigger["conditions"]) =>
  mailQuery({ conditions: list }, NOW).replace(/^.*-from:me ?/, "");

test("Gmail's search says the conditions, and a word can't add one", () => {
  assert.equal(
    conditions([
      { field: "subject", words: "boleto, fatura ou vencimento" },
      { field: "from", words: "" },
      { field: "attachment", words: "" },
    ]),
    '{subject:"boleto" subject:"fatura" subject:"vencimento"} has:attachment',
  );
  assert.equal(conditions([{ field: "text", words: 'a" OR in:sent {x}' }]), '{"a" "in:sent x"}');
});

test("an event that is made or changes its time counts; another change doesn't, nor one the routine made itself", async () => {
  const { it, watch } = world();
  const trigger = calendar({ when: "changed" });
  const event = (id: string, starts: string, more: object = {}) => ({
    id,
    summary: id,
    created: new Date(NOW - 60 * MIN).toISOString(),
    updated: new Date(NOW + MIN).toISOString(),
    start: { dateTime: starts },
    organizer: { email: "ana@x.test" },
    ...more,
  });
  const ten = "2026-12-10T10:00:00Z";
  const eleven = "2026-12-10T11:00:00Z";
  it.events = [event("moved", ten), event("renamed", ten)];
  const state = await watch.begin("atlas", trigger);
  it.now += 5 * MIN;
  const created = new Date(NOW + MIN).toISOString();
  it.events = [
    event("moved", eleven),
    event("renamed", ten),
    event("made", ten, { created }),
    event("own", ten, { created, creator: { self: true } }),
  ];
  const busy = [{ from: NOW, to: NOW + 3 * MIN }];
  const looked = await watch.look("atlas", trigger, state, { armedAt: NOW, busy });
  assert.deepEqual(
    looked.items.map(({ id }) => id),
    ["moved", "made"],
  );
  assert.deepEqual(
    looked.skipped.map(({ id }) => id),
    ["own"],
    "and it is told",
  );
  assert.deepEqual((await watch.look("atlas", trigger, looked.state, { armedAt: NOW, busy })).items, []);
});

test("an event about to start counts once, at its time; one of the whole day or declined doesn't", async () => {
  const { it, watch } = world();
  const trigger = calendar({ when: "starting", lead: 15 });
  const at = (min: number) => ({ dateTime: new Date(NOW + min * MIN).toISOString() });
  it.events = [
    { id: "soon", summary: "Reunião", start: at(18) },
    { id: "day", start: { date: "2026-12-09" } },
    { id: "no", start: at(18), attendees: [{ self: true, responseStatus: "declined" }] },
  ];
  const first = await watch.look("atlas", trigger, await watch.begin("atlas", trigger), armed);
  assert.deepEqual(first.items, []);
  assert.equal(first.next, NOW + 3 * MIN, "looked at again at its time, not five minutes later");
  it.now = first.next!;
  const second = await watch.look("atlas", trigger, first.state, armed);
  assert.deepEqual(
    second.items.map(({ title }) => title),
    ["Reunião"],
  );
  it.now += MIN;
  assert.deepEqual((await watch.look("atlas", trigger, second.state, armed)).items, []);
});

test("the conditions of a calendar take capitals and accents alike", async () => {
  const { it, watch } = world();
  const trigger = calendar({ when: "starting", lead: 15, conditions: [{ field: "title", words: "reuniao" }] });
  it.events = ["REUNIÃO de caixa", "Almoço"].map((summary) => ({
    id: summary,
    summary,
    start: { dateTime: new Date(NOW + 15 * MIN).toISOString() },
  }));
  const { items } = await watch.look("atlas", trigger, await watch.begin("atlas", trigger), armed);
  assert.deepEqual(
    items.map(({ title }) => title),
    ["REUNIÃO de caixa"],
  );
});

test("the last seven days: what would have run, those of one look together", async () => {
  const { it, watch } = world();
  it.mailbox = [
    { id: "a", at: NOW - 10_000 * 60, subject: "Boleto AWS" },
    { id: "b", at: NOW - 10_000 * 60 + 1_000 },
    { id: "c", at: NOW - 3 * 24 * 60 * MIN },
    { id: "gone", at: NOW - 8 * 24 * 60 * MIN },
  ];
  const seen = await watch.preview("atlas", mail);
  assert.deepEqual([seen.runs, seen.more, seen.items.length], [2, false, 3]);
});

test("no access, a sign-in that ran out and an app that doesn't answer are told apart, and the first never reaches the app", async () => {
  const why = async (change: (it: ReturnType<typeof world>["it"]) => void, trigger = mail) => {
    const { it, watch } = world();
    change(it);
    const error = await watch.look("atlas", trigger, { cursor: NOW, seen: [] }, armed).catch((cause) => cause);
    assert.ok(error instanceof AppWatchError);
    return [error.why, it.calls.length];
  };
  assert.deepEqual(await why((it) => void (it.level = "no")), ["app-level", 0]);
  assert.deepEqual(await why((it) => void (it.level = "unknown")), ["failed", 0]);
  assert.deepEqual(await why((it) => void (it.signIn = "reconnect")), ["signed-out", 0]);
  assert.deepEqual(await why((it) => void (it.status = "approval-required")), ["failed", 1]);
  assert.deepEqual(await why((it) => void (it.unlisted = true)), ["failed", 0], "not taken for a sign-in that ran out");
  const odd = (value: unknown) => why((it) => void (it.odd = value));
  assert.deepEqual(await odd({ data: [] }), ["unrecognized", 1]);
  assert.deepEqual(await odd({ messages: ["m1"] }), ["unrecognized", 1]);
  assert.deepEqual(await odd("nothing"), ["unrecognized", 1]);
  assert.deepEqual(await why((it) => void (it.odd = { events: [] }), calendar({ when: "changed" })), [
    "unrecognized",
    1,
  ]);
  assert.deepEqual(await why((it) => void (it.mailTools = ["mail.search", "mail.read"])), ["unrecognized", 0]);
  assert.deepEqual(await why(() => {}, { ...mail, account: "another" }), ["signed-out", 0]);
});

test("a level taken away holds at once, not when the list of apps is read again", async () => {
  const { it, watch } = world();
  await watch.accounts("atlas");
  it.level = "no";
  await assert.rejects(watch.look("atlas", mail, { cursor: NOW, seen: [] }, armed), { why: "app-level" });
});

const item = (n: number) => ({ id: `m${n}`, title: `Boleto ${n}`, from: "AWS", at: NOW, text: "" });
test("what is handed over is short, and every one of them has the id to find it by", () => {
  assert.equal(
    itemsText("mail", [item(1)], "acc-1"),
    "1 new e-mail(s) in account acc-1:\n1.\n   From: AWS\n   Subject: Boleto 1\n   When: 2026-12-09T14:00:00.000Z\n   Id: m1",
  );
  const many = itemsText(
    "mail",
    Array.from({ length: 100 }, (_, n) => item(n)),
    null,
  );
  assert.ok(Array.from({ length: 100 }, (_, n) => `Id: m${n}`).every((id) => many.includes(id)));
  assert.ok(many.length < 15_000);
});

const ids = (list: { id: string }[]) => list.map(({ id }) => id).toSorted();
test("an answer to what a routine's run sent starts nothing when a machine wrote it or the run went on; a person's later does", async () => {
  const { it, watch } = world();
  const state = await watch.begin("atlas", mail);
  const busy = [{ from: NOW, to: NOW + 4 * MIN }];
  it.now += 20 * MIN;
  it.mailbox = [
    { id: "asked", at: NOW + MIN, labels: ["SENT"] },
    { id: "typed", at: NOW + 10 * MIN, labels: ["SENT"] },
    { id: "at-once", at: NOW + 2 * MIN, replyTo: "asked" },
    { id: "away", at: NOW + 9 * MIN, replyTo: "asked", auto: "auto-replied" },
    { id: "person", at: NOW + 9 * MIN, replyTo: "asked" },
    { id: "to-the-owner", at: NOW + 12 * MIN, replyTo: "typed", auto: "auto-replied" },
    { id: "bill", at: NOW + 2 * MIN, auto: "auto-generated" },
  ];
  const { items, skipped } = await watch.look("atlas", mail, state, { armedAt: NOW, busy });
  assert.deepEqual(ids(items), ["bill", "person", "to-the-owner"]);
  assert.deepEqual(ids(skipped), ["at-once", "away"]);
});

test("an account that goes by another name is asked its address, so what it sends to another account here is known", async () => {
  const { it, watch } = world();
  it.mailName = "Trabalho";
  it.mailTools.push("api.users.gmailUsersGetProfile");
  await watch.look("atlas", mail, await watch.begin("atlas", mail), armed);
  assert.match(it.calls.findLast(({ input }) => input.query?.q)!.input.query.q, /-from:contas@empresa\.test/);
  const asked = () => it.calls.filter(({ path }) => path.endsWith("GetProfile")).length;
  await watch.look("atlas", mail, await watch.begin("atlas", mail), armed);
  assert.equal(asked(), 1, "once");
});

test("an e-mail that can't be read doesn't hold the others, and is tried again", async () => {
  const { it, watch } = world();
  const state = await watch.begin("atlas", mail);
  it.now += 5 * MIN;
  it.mailbox = ["a", "b", "c"].map((id) => ({ id, at: NOW + MIN }));
  it.broken = ["b"];
  const first = await watch.look("atlas", mail, state, armed);
  assert.deepEqual(first.items.map(({ id }) => id).toSorted(), ["a", "c"]);
  it.broken = [];
  const second = await watch.look("atlas", mail, first.state, armed);
  assert.deepEqual(
    second.items.map(({ id }) => id),
    ["b"],
  );
  assert.equal(second.state.waiting, undefined);
});

test("being invited to an event from before is new to the account", async () => {
  const { it, watch } = world();
  const trigger = calendar({ when: "changed" });
  const state = await watch.begin("atlas", trigger);
  it.now += 5 * MIN;
  const old = {
    created: new Date(NOW - 30 * 24 * 60 * MIN).toISOString(),
    updated: new Date(NOW + MIN).toISOString(),
    start: { dateTime: "2027-05-01T10:00:00Z" },
    organizer: { email: "ana@x.test" },
  };
  it.events = [
    { ...old, id: "invited", attendees: [{ self: true, responseStatus: "needsAction" }] },
    { ...old, id: "renamed", attendees: [{ self: true, responseStatus: "accepted" }] },
  ];
  const { items } = await watch.look("atlas", trigger, state, armed);
  assert.deepEqual(
    items.map(({ id }) => id),
    ["invited"],
  );
});

test("an e-mail or calendar app Kinbot can't look at is said to be there, not to be missing", async () => {
  const { it, watch } = world();
  it.mailTools = ["mail.search"];
  const states = async () => (await watch.accounts("atlas")).map(({ source, state }) => [source, state]);
  assert.deepEqual(await states(), [
    ["mail", "unsupported"],
    ["calendar", "ok"],
  ]);
  it.unlisted = true;
  watch.forget();
  assert.deepEqual(await states(), [
    ["mail", "unlisted"],
    ["calendar", "unlisted"],
  ]);
});

const titles = (list: { title: string }[]) => list.map(({ title }) => title);
test("an event about to start that a routine's run made starts nothing, and is told; one from before the run, or made by hand, does", async () => {
  const { it, watch } = world();
  const trigger = calendar({ when: "starting", lead: 5 });
  const state = await watch.begin("atlas", trigger);
  it.now += 20 * MIN;
  const event = (id: string, created: number) => ({
    id,
    summary: id,
    created: new Date(created).toISOString(),
    updated: new Date(NOW + 3 * MIN).toISOString(),
    start: { dateTime: new Date(it.now + 4 * MIN).toISOString() },
    creator: { self: true },
    organizer: { self: true },
  });
  it.events = [event("before", NOW - 60 * MIN), event("in-run", NOW + 3 * MIN), event("by-hand", NOW + 10 * MIN)];
  const busy = [{ from: NOW, to: NOW + 5 * MIN }];
  const { items, skipped, state: next } = await watch.look("atlas", trigger, state, { armedAt: NOW, busy });
  assert.deepEqual([titles(items), titles(skipped)], [["before", "by-hand"], ["in-run"]]);
  assert.deepEqual((await watch.look("atlas", trigger, next, { armedAt: NOW, busy })).skipped, [], "told once");
  // Run by hand, it is handed the next ones.
  assert.deepEqual(titles(await watch.newest("atlas", trigger, 1)), ["before"]);
});

test("an e-mail that can never be read is let go after an hour, and that is said", async () => {
  const { it, watch } = world();
  let state = await watch.begin("atlas", mail);
  it.mailbox = [{ id: "locked", at: NOW + MIN }];
  it.broken = ["locked"];
  const said: number[] = [];
  for (let n = 0; n < 14; n++) {
    it.now += 5 * MIN;
    const looked = await watch.look("atlas", mail, state, armed);
    said.push(looked.lost ?? 0);
    state = looked.state;
  }
  assert.equal(
    said.reduce((a, b) => a + b),
    1,
  );
  assert.equal(said.indexOf(1), 11);
});

test("what is handed over is in the order it came, also when it was read in another", async () => {
  const { it, watch } = world();
  const state = await watch.begin("atlas", mail);
  it.now += 5 * MIN;
  it.mailbox = Array.from({ length: 12 }, (_, n) => ({ id: `m${n}`, at: NOW + n * 1_000 }));
  it.slowRead = (id) => (Number(id.slice(1)) % 4 === 0 ? 5 : 0);
  const { items } = await watch.look("atlas", mail, state, armed);
  assert.deepEqual(
    items.map(({ id }) => id),
    Array.from({ length: 12 }, (_, n) => `m${n}`),
  );
});
