// The script that measures a real Google, against the made-up one: what it says of a late one, that it touches nothing else and puts
// all back, and that nothing of the account is in what it prints.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { executorConfiguration } from "../server/executor-config.mts";
import { createExecutorProxy } from "../server/executor-proxy.mts";
import { fakeExecutor } from "../server/receipts-testkit.mts";
import { follow, googleLag, lagOptions } from "./google-lag.mts";

const OPTIONS = {
  mail: { app: "gmail", account: "acc" },
  calendar: { app: "agenda", account: "acc", id: "Teste Kinbot secreta" },
  seconds: 0.2,
  gapMs: 5,
};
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
  const run = (options: Parameters<typeof googleLag>[1] = OPTIONS) =>
    googleLag(
      (slug, init) => proxy.request(slug, { ...init, asBot: false, gated: false }),
      options,
      (line) => void said.push(line),
    );
  const { google } = executor;
  google.addMail("theirs", ["INBOX", "UNREAD"], { subject: "Re: Teste Kinbot" });
  google.addMail("a", ["INBOX", "UNREAD"], { subject: "Teste Kinbot 1" });
  google.addMail("b", ["INBOX"], { subject: "Teste Kinbot 2" });
  google.addEvent("private", { summary: "Consulta", start: { date: "2026-01-07" }, end: { date: "2026-01-08" } });
  return { executor, google, run, said };
}

test("it says when each thing shows, puts all back, touches nothing else and prints nothing of the account", async (t) => {
  const { google, executor, run, said } = await kit(t);
  const kept = structuredClone([google.mails.get("theirs"), google.events.get("private")]);
  google.state.slow = 2;
  executor.state.asks = (path) => (/Get$|List$/.test(path) ? [] : ["approval"]);
  await run();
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
      "delete",
      "all was put back",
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
  assert.deepEqual(google.mails.get("a")!.labelIds.toSorted(), ["INBOX", "UNREAD"]);
  assert.deepEqual(google.mails.get("b")!.labelIds, ["INBOX"]);
  assert.ok([...google.events].every(([id, one]) => id === "private" || one.status === "cancelled"));
  assert.doesNotMatch(JSON.stringify(said), /Teste|secreta|Shop|acc"|@|ev\d|"[ab]"|"e\d/u);
});

test("without what is there for it, nothing is changed; one that fails midway puts back what it changed", async (t) => {
  const { google, executor, run } = await kit(t);
  google.mails.delete("b");
  await assert.rejects(run({ ...OPTIONS, calendar: undefined }), /two e-mails/);
  await assert.rejects(run({ ...OPTIONS, mail: undefined, calendar: { ...OPTIONS.calendar, id: "primary" } }), /name/);
  const other = { ...OPTIONS.calendar, id: "Família" };
  await assert.rejects(run({ ...OPTIONS, mail: undefined, calendar: other }), /name/);
  assert.ok(executor.calls.every((one) => /Get$|List$/.test(one.path)));
  google.addMail("b", ["INBOX"], { subject: "Teste Kinbot 2" });
  executor.state.on = (message: any) => (/MessagesUntrash/.test(JSON.stringify(message.params ?? {})) ? 500 : null);
  await assert.rejects(run());
  assert.deepEqual(google.mails.get("a")!.labelIds.toSorted(), ["INBOX", "UNREAD"]);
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
