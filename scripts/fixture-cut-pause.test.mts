// What a person said of a cut answer while its bot was paused (section 54), through the real gateway: written to the same chat in the very
// instant the bot is back, a message goes after it, and neither is lost or sent twice.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { STOPPED_BY_PERSON } from "../shared/cut-answer.mts";
import { continueId } from "../shared/reserve.mts";
import { createFixture } from "./fixture.mts";

const THREAD = "thread-conv-vps";
const RUN = "conv-vps-1";
const until = async (what: () => Promise<unknown>, said: string) => {
  for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100)))
    if (await what()) return;
  assert.fail(said);
};

test("a message written as the bot comes back goes after what was said of the cut answer", async (t) => {
  const fixture = await createFixture({ scenario: "cut-answer" });
  t.after(() => fixture.close());
  // As the page does, through the gateway's own door.
  const page = new T3Client({ baseUrl: `${fixture.url}/t3`, token: "fixture-only" });
  t.after(() => page.close());
  await page.connect();
  const write = (id: string) =>
    page.dispatch({
      type: "message.dispatch",
      commandId: id,
      messageId: id,
      threadId: THREAD,
      text: "And the backup?",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
  await page.dispatch({ type: "thread.stop", commandId: "stop", threadId: THREAD, reason: STOPPED_BY_PERSON });
  const cut = async () => (await fixture.request(`/api/cut-answers/${THREAD}`)).body.cut;
  await until(async () => (await cut())?.open, "the answer was cut");
  const pause = "/api/bots/alpha/pause";
  assert.equal((await fixture.request(pause, "POST", { until: null, running: "stop" })).status, 200);
  const said = await fixture.request(`/api/cut-answers/${THREAD}/go-on`, "POST", { runId: RUN, said: "not" });
  assert.deepEqual([said.status, said.body.code], [202, "kept-for-pause"]);
  assert.deepEqual((await cut()).kept, { said: "not" });
  const back = fixture.request(pause, "DELETE");
  const written: Promise<unknown>[] = [];
  for (let at = 0; at < 4; at++) {
    written.push(write(`written-${at}`));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await Promise.all([back, ...written]);
  const sent = async () => {
    const seen = await page.call("orchestration.getThreadProjection", { threadId: THREAD });
    const items = (seen.turnItems as { type: string; ordinal: number; messageId?: string }[]).toSorted(
      (a, b) => a.ordinal - b.ordinal,
    );
    return items
      .flatMap((item) => (item.type === "user_message" && item.messageId ? [item.messageId] : []))
      .filter((id) => id === continueId(RUN) || id.startsWith("written-"));
  };
  await until(async () => (await sent()).includes("written-0"), `what was written went too: ${await sent()}`);
  const order = await sent();
  assert.equal(order[0], continueId(RUN));
  assert.equal(order.filter((id) => id === continueId(RUN)).length, 1);
});
