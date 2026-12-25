// The script that measures a real Google, against the made-up one: what it says of a late one, that it touches nothing else and puts
// all back, and that nothing of the account is in what it prints.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { executorConfiguration } from "../server/executor-config.mts";
import { createExecutorProxy } from "../server/executor-proxy.mts";
import { fails } from "../server/fake-google.mts";
import { fakeExecutor } from "../server/receipts-testkit.mts";
import { follow, googleLag, lagOptions, MOST, type Pace } from "./google-lag.mts";

const OPTIONS = {
  mail: { app: "gmail", account: "acc" },
  calendar: { app: "agenda", account: "acc", id: "Teste Kinbot secreta" },
  seconds: 5,
};
/** A minute of a tenth of a second. */
const FAST: Pace = { gap: 2, slow: 4, minute: 100, calm: 60, check: 4 };
const MINE = { from: "Eu <me@x.test>", to: "me@x.test" };
async function kit(t: TestContext) {
  const executor = await fakeExecutor(t);
  const { profile } = executorConfiguration({
    EXECUTOR_URL: executor.origin,
    EXECUTOR_ORG: "org",
    EXECUTOR_TOKEN: "real-token",
  });
  const proxy = createExecutorProxy({
    resolveAuth: async () => null,
    profile: () => profile,
    allowed: () => true,
    approval: async () => undefined,
  });
  const said: any[] = [];
  const run = (options: Parameters<typeof googleLag>[1] = OPTIONS, signal?: AbortSignal, pace = FAST) =>
    googleLag(
      (slug, init) => proxy.request(slug, { ...init, asBot: false, gated: false }),
      options,
      (line) => void said.push(line),
      { pace, ...(signal ? { signal } : {}) },
    );
  const { google } = executor;
  google.addMail("theirs", ["INBOX", "UNREAD", "SENT"], { subject: "Re: Teste Kinbot", ...MINE });
  google.addMail("a", ["INBOX", "UNREAD", "SENT"], { subject: "Teste Kinbot 1", ...MINE });
  google.addMail("b", ["INBOX", "SENT"], { subject: "Teste Kinbot 2", ...MINE });
  google.addEvent("private", { summary: "Consulta", start: { date: "2026-01-07" }, end: { date: "2026-01-08" } });
  /** All as it was before: what the script is for, and what it isn't. */
  const was = structuredClone(["theirs", "a", "b"].map((id) => google.mails.get(id)!.labelIds.toSorted()));
  const isBack = () => {
    assert.deepEqual(
      ["theirs", "a", "b"].map((id) => google.mails.get(id)!.labelIds.toSorted()),
      was,
    );
    assert.ok(
      [...google.events].every(([id, one]) =>
        id === "private" ? one.status !== "cancelled" : one.status === "cancelled",
      ),
    );
  };
  return { executor, google, run, said, isBack };
}
/** The message that calls this tool. */
const calls = (message: any, tool: string) => new RegExp(`${tool}"`).test(JSON.stringify(message.params ?? {}));

test("it says when each thing shows, puts all back, touches nothing else and prints nothing of the account", async (t) => {
  const { google, executor, run, said, isBack } = await kit(t);
  const kept = structuredClone([google.mails.get("theirs"), google.events.get("private")]);
  google.state.slow = 2;
  executor.state.asks = (path) => (/(Get|List|GetProfile)$/.test(path) ? [] : ["approval"]);
  assert.equal(await run(), true);
  assert.deepEqual(
    said.map((one) => one.op ?? one.end),
    [
      "modify",
      "modify, twice in a row",
      "batchModify",
      "trash",
      "untrash",
      "patch",
      "patch, twice in a row",
      "patch, only the colour",
      "delete",
      "all is back",
    ],
  );
  for (const { op, things, reads, answer } of said.slice(0, -1)) {
    assert.ok(reads > 3, op);
    assert.equal(things.length, op === "batchModify" ? 2 : 1);
    for (const { firstSeenMs, wentBack } of things) {
      assert.ok(
        Object.values(firstSeenMs).some((ms) => typeof ms === "number"),
        op,
      );
      assert.ok(
        Object.values(wentBack).every((times) => times === 0),
        op,
      );
    }
    if (op === "patch")
      assert.deepEqual(answer, {
        nextRead: { etag: "another", updated: "the read is earlier" },
        lastRead: { etag: "same", updated: "same" },
      });
  }
  assert.deepEqual([google.mails.get("theirs"), google.events.get("private")], kept);
  isBack();
  assert.doesNotMatch(JSON.stringify(said), /Teste|secreta|Shop|acc"|@|ev\d|kinbotlag|"[ab]"|"e\d/u);
});

test("whether `updated` moves with a colour alone is said", async (t) => {
  const { google, run, said } = await kit(t);
  const colour = () => said.find((one) => one.op === "patch, only the colour").things[0].firstSeenMs;
  await run({ ...OPTIONS, mail: undefined });
  assert.equal(typeof colour().updated, "number");
  said.length = 0;
  google.state.still = true;
  await run({ ...OPTIONS, mail: undefined });
  assert.equal(colour().updated, null);
  assert.equal(typeof colour().etag, "number");
});

test("without what is there for it, nothing is changed", async (t) => {
  const { google, executor, run } = await kit(t);
  const only = { ...OPTIONS, calendar: undefined };
  for (const more of [
    { from: "x@other.test" },
    { to: "x@other.test" },
    { to: "me@x.test, x@other.test" },
    { from: '"me@x.test" <x@other.test>' },
  ]) {
    google.addMail("b", ["INBOX", "SENT"], { subject: "Teste Kinbot 2", ...MINE, ...more });
    await assert.rejects(run(only), /two e-mails/, JSON.stringify(more));
  }
  google.addMail("b", ["INBOX"], { subject: "Teste Kinbot 2", ...MINE });
  await assert.rejects(run(only), /two e-mails/, "one it didn't send");
  for (const id of ["primary", "Família"])
    await assert.rejects(run({ ...OPTIONS, mail: undefined, calendar: { ...OPTIONS.calendar, id } }), /name/);
  assert.ok(executor.calls.every((one) => /Get$|List$|GetProfile$/.test(one.path)));
});

test("stopped or failing anywhere, it puts each thing back in a session of its own and says so only once it is read", async (t) => {
  const cases: Record<string, [string, () => unknown]> = {
    "told to stop": ["MessagesTrash", () => null],
    "asked for calm": ["MessagesUntrash", () => limited],
    "its session is gone": ["MessagesUntrash", () => 404],
    "a changed event, no answer": ["EventsPatch", () => "cut"],
  };
  const limited = {
    structuredContent: {
      status: "completed",
      execution: { ok: true, value: [fails.limited("me@x.test")], toolCalls: [] },
    },
  };
  for (const [name, [tool, answer]] of Object.entries(cases))
    await t.test(name, async (inner) => {
      const { executor, run, said, isBack } = await kit(inner);
      const stop = new AbortController();
      let dead = "";
      let once = false;
      let again = false;
      executor.state.on = (message: any) => {
        if (dead && executor.state.session === dead) return 404;
        // Google still wants calm when the first thing is given back.
        if (name === "asked for calm" && once && !again && calls(message, "MessagesModify"))
          return ((again = true), answer());
        if (once || !calls(message, tool)) return null;
        once = true;
        if (name === "told to stop") stop.abort();
        if (name === "its session is gone") dead = executor.state.session;
        return answer();
      };
      await assert.rejects(run(OPTIONS, stop.signal));
      isBack();
      assert.deepEqual(said.at(-1), { end: "all is back" });
    });
});

test("an event made with its answer lost is taken out by the id it was given", async (t) => {
  const { executor, google, run, isBack } = await kit(t);
  executor.state.on = (message: any) => {
    if (!calls(message, "EventsInsert")) return null;
    const { body } = message.params.arguments.calls[0].input.input;
    google.addEvent(body.id, body);
    return "cut";
  };
  await assert.rejects(run({ ...OPTIONS, mail: undefined }));
  assert.equal(google.events.size, 2);
  isBack();
});

test("what isn't surely back is named by its number, and the others are put back all the same", async (t) => {
  const { executor, google, run, said } = await kit(t);
  let broken = false;
  executor.state.on = (message: any) => {
    broken ||= calls(message, "MessagesUntrash");
    return broken && /MessagesModify".*"id":"a"/.test(JSON.stringify(message.params ?? {})) ? 500 : null;
  };
  assert.equal(await run({ ...OPTIONS, calendar: undefined }), false);
  assert.deepEqual(said.at(-1), { end: "not surely back", left: ["e-mail 1, counting from the newest"] });
  assert.ok(!google.mails.get("b")!.labelIds.includes("UNREAD"));
});

test("it never asks for more than thirty things a minute, and changes nothing while Google wants calm", async (t) => {
  const { executor, run } = await kit(t);
  const minute = 400;
  const asked: number[] = [];
  executor.state.on = (message: any) => {
    const given = message.params?.arguments?.calls;
    if (given) asked.push(...[given].flat().map(() => Date.now()));
    return null;
  };
  await run(OPTIONS, undefined, { ...FAST, minute });
  assert.ok(asked.length > 100);
  // A few milliseconds for the way there.
  const most = Math.max(...asked.map((at, from) => asked.slice(from).filter((one) => one < at + minute - 60).length));
  assert.ok(most <= MOST, `${most} in a minute`);

  const calm = 300;
  let since = 0;
  const waits: number[] = [];
  executor.state.on = (message: any) => {
    if (since && calls(message, "MessagesModify")) waits.push(Date.now() - since);
    if (since || !calls(message, "MessagesUntrash")) return null;
    since = Date.now();
    return {
      structuredContent: {
        status: "completed",
        execution: { ok: true, value: [fails.limited("me@x.test")], toolCalls: [] },
      },
    };
  };
  await assert.rejects(run({ ...OPTIONS, calendar: undefined }, undefined, { ...FAST, calm }));
  assert.ok(waits.length === 2 && waits[0]! >= calm - 5, String(waits));
});

test("a signal puts the things back before the script ends", { skip: process.platform === "win32" }, async (t) => {
  const cases = [
    ["SIGINT", "mail", "MessagesModify"],
    ["SIGTERM", "calendar", "EventsInsert"],
    ["SIGHUP", "calendar", "EventsPatch"],
  ] as const;
  for (const [signal, what, tool] of cases)
    await t.test(signal, async (inner) => {
      const { executor, isBack, google } = await kit(inner);
      const args =
        what === "mail"
          ? ["--mail-app", "gmail", "--mail-account", "acc"]
          : ["--calendar-app", "agenda", "--calendar-account", "acc", "--calendar", OPTIONS.calendar.id];
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL("./google-lag.mts", import.meta.url)), "--go", ...args],
        {
          env: {
            PATH: process.env.PATH,
            EXECUTOR_URL: executor.origin,
            EXECUTOR_ORG: "org",
            EXECUTOR_TOKEN: "real-token",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      inner.after(() => child.kill("SIGKILL"));
      let out = "";
      for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (text) => (out += String(text)));
      let changed = false;
      executor.state.on = (message: any) => {
        if (!changed && calls(message, tool)) {
          changed = true;
          setTimeout(() => child.kill(signal), 50);
        }
        return null;
      };
      const code = await new Promise((resolve) => child.on("close", resolve));
      assert.equal(code, 1, out);
      assert.match(out, /"end":"all is back"/);
      if (what === "calendar") assert.equal(google.events.size, 2, "it had been made");
      isBack();
    });
});

const shot = (state: boolean, historyId: string, etag: string, second: number) =>
  ({ state, versions: { historyId, etag, updated: `2026-01-01T00:00:0${second}Z` } }) as const;
test("a read that goes back is counted, and a new state with the old version too", () => {
  const seen = follow({ state: false, versions: { historyId: "9", etag: "a", updated: "2026-01-01T00:00:00Z" } });
  seen.see(shot(true, "9", "a", 0), 10);
  seen.see(shot(true, "10", "b", 1), 20);
  seen.see(shot(false, "9", "a", 0), 30);
  seen.see(shot(true, "10", "b", 1), 40);
  assert.deepEqual(seen.said(), {
    firstSeenMs: { state: 10, historyId: 20, etag: 20, updated: 20 },
    wentBack: { state: 1, historyId: 1, etag: 1, updated: 1 },
    newStateOldVersion: 1,
  });
});

test("nothing is done without --go, and what isn't understood is said", () => {
  const mail = ["--mail-app", "gmail", "--mail-account", "x"];
  assert.equal(lagOptions(mail)!.go, false);
  assert.equal(lagOptions(["--go", ...mail])!.go, true);
  for (const wrong of [[], ["--go"], [...mail, "--what"], [...mail, "--calendar", "x"], [...mail, "--seconds", "900"]])
    assert.equal(lagOptions(wrong), null, wrong.join(" "));
});
