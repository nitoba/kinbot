// The `dashboard` fixture scenario (#307): the dashboard file it seeds is one the gateway reads whole (three tabs, a card in each
// state, three on Home), and its chats hold the bot's pin and the bot's offer as recorded calls.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseDashboard } from "../server/dashboard.mts";
import { T3Client } from "../server/t3rpc.mts";
import { checkUiSpec } from "../shared/ui-spec.mts";
import { seedDashboard } from "./fixture-dashboard.mts";
import { startFakeT3 } from "./fixture-t3.mts";

type Json = any;

test("the seeded dashboard reads whole: tabs, every state, three on Home", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "fixture-dashboard-"));
  try {
    await mkdir(path.join(root, "bots/.botapp"), { recursive: true });
    await seedDashboard(root, "pt");
    const raw = JSON.parse(await readFile(path.join(root, "bots/.botapp/dashboard.json"), "utf8"));
    const state = parseDashboard(raw);
    assert.deepEqual(
      state.tabs.map((tab) => tab.name),
      ["Casa", "Dinheiro", "Saúde"],
    );
    assert.equal(state.cards.length, raw.cards.length, "the gateway keeps every card");
    for (const card of state.cards) assert.equal(checkUiSpec(card.spec).ok, true, card.title);
    assert.equal(state.cards.filter((card) => card.home).length, 3);
    assert.ok(state.cards.some((card) => card.refreshing));
    assert.ok(state.cards.some((card) => card.stale?.reason === "off"));
    assert.ok(state.cards.some((card) => card.stale?.reason === "app" && card.stale.app));
    assert.ok(
      state.cards.some((card) => card.routine === null),
      "one pinned as it is",
    );
    assert.deepEqual(new Set(state.cards.map((card) => card.size)), new Set(["small", "wide"]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("its chats hold the bot's pin and the bot's offer", { timeout: 20000 }, async () => {
  const fake = await startFakeT3("/unused", 0, { scenario: "dashboard" });
  const rpc = new T3Client({ baseUrl: `http://127.0.0.1:${fake.port}`, token: "fixture-only" });
  try {
    await rpc.connect();
    const tool = async (threadId: string, name: string) => {
      const data = (await rpc.call("orchestration.getThreadProjection", { threadId })) as Json;
      return (data.turnItems as Json[]).find((item) => item.toolName === `mcp__bot__${name}`);
    };
    const pin = await tool("thread-dash-pin", "dashboard_pin");
    assert.equal(JSON.parse(pin.output).cardId, "card_fixture0004", "the Undo line names a seeded card");
    assert.equal(checkUiSpec(pin.input.spec).ok, true);
    const offer = await tool("thread-dash-suggest", "dashboard_suggest");
    assert.equal(JSON.parse(offer.output).shown, true);
    assert.equal(checkUiSpec(offer.input.spec).ok, true);
  } finally {
    rpc.close();
    await fake.close();
  }
});
