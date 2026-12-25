// The real gateway against the fake T3 (#423): a plan near its end moves the next answer, a renewed one brings it back, and an
// answer the plan stops goes on once in the reserve.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";

type Json = any;

const until = async (what: string, ready: () => Promise<boolean>) => {
  for (let i = 0; i < 80; i++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail(what);
};

test("a conversation goes to its reserve and comes back, through the gateway", { timeout: 90_000 }, async () => {
  const fixture = await createFixture({ scenario: "reserve" });
  try {
    const post = (path: string) => fixture.request(path, "POST");
    const put = (body: object) => fixture.request("/api/reserve", "PUT", body);
    const thread = async (id: string): Promise<Json> => (await fixture.request("/api/reserve")).body.threads[id];
    const plans = (body: object) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/reserve`, { method: "POST", body: JSON.stringify(body) });

    const model = { instanceId: "codex", model: "gpt-5" };
    assert.equal((await put({ plans: { claudeAgent: { model } } })).body.company, "OpenAI");
    assert.equal((await put({ on: true, plans: { claudeAgent: { model, acceptsCompany: "OpenAI" } } })).status, 200);
    await plans({ claude: 92 });
    await until("it never moved", async () => {
      await post("/api/reserve/threads/reserve-trip/ready");
      return (await thread("reserve-trip"))?.on?.to.model === "gpt-5";
    });
    await plans({ claude: 3 });
    await until("it never came back", async () => {
      await post("/api/reserve/threads/reserve-trip/ready");
      return !(await thread("reserve-trip")).on;
    });
    assert.deepEqual(
      (await thread("reserve-trip")).events.map((event: Json) => event.kind),
      ["switched", "back"],
    );

    // An answer longer than T3's window: the e-mail it began with is told to the model that goes on.
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    await rpc.connect();
    try {
      await rpc.dispatch({
        type: "message.dispatch",
        threadId: "reserve-trip",
        messageId: "long-one",
        text: "Uma resposta longa que chega ao limite",
        attachments: [],
      });
    } finally {
      rpc.close();
    }
    const told = async (): Promise<string> => {
      const said = await plans({}).then((response) => response.json() as Promise<Json>);
      return said.told["reserve-trip"] ?? "";
    };
    await until("it never went on", async () => (await told()).startsWith("[Kinbot]"));
    assert.match(await told(), /gmail\.send_email.*sent 42/u);
  } finally {
    await fixture.close();
  }
});
