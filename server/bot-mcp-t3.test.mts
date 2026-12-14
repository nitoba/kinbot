import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearBotMcpViaT3,
  supportsMcpSettings,
  switchOffMcpServers,
  syncBotMcpViaT3,
  t3HttpEntry,
  type SettingsPool,
} from "./bot-mcp-t3.mts";
import { createMcpServers } from "./mcp-servers.mts";

/** A T3 whose settings live in memory; secrets come back redacted, as T3 answers them. */
function fakeT3(initial: any, { failUpdate = false } = {}) {
  let settings = structuredClone(initial);
  const calls: Array<{ environmentId: string | null | undefined; tag: string; payload: any }> = [];
  const redact = (value: any): any =>
    JSON.parse(
      JSON.stringify(value, (key, v) =>
        v && typeof v === "object" && v.sensitive === true && "value" in v
          ? { ...v, value: "", valueRedacted: true }
          : v,
      ),
    );
  const pool: SettingsPool = {
    call: async <T,>(environmentId: string | null | undefined, tag: string, payload: object = {}) => {
      calls.push({ environmentId, tag, payload });
      if (tag === "server.getSettings") {
        if (settings === "throw") throw new Error("unknown method");
        return redact(settings) as T;
      }
      if (tag === "server.getConfig") return null as T;
      if (tag === "server.updateSettings") {
        if (failUpdate) throw new Error("bad value Bearer tok-secret");
        const patch = (payload as any).patch;
        for (const [id, entry] of Object.entries(patch.projectSettingsOverrides ?? {})) {
          settings.projectSettingsOverrides = { ...(settings.projectSettingsOverrides ?? {}), [id]: entry };
        }
        return redact(settings) as T;
      }
      throw new Error(`unexpected ${tag}`);
    },
  };
  return { pool, calls, settings: () => settings };
}

test("older T3 Code without mcpServers keeps the legacy dotfiles", async () => {
  const t3 = fakeT3({ defaultModel: null });
  const result = await syncBotMcpViaT3({
    pool: t3.pool,
    environmentId: "env-nas",
    projectId: "p1",
    botMcpUrl: "http://127.0.0.1:3780/mcp/bot",
    botToken: "tok",
  });
  assert.deepEqual(result, { managedByT3: false });
  assert.equal(
    t3.calls.some((c) => c.tag === "server.updateSettings"),
    false,
  );
  assert.equal(supportsMcpSettings({ mcpServers: {} }), true);
  assert.equal(supportsMcpSettings({}), false);
});

test("an unreadable T3 also falls back to the dotfiles", async () => {
  const t3 = fakeT3("throw");
  assert.deepEqual(
    await syncBotMcpViaT3({
      pool: t3.pool,
      environmentId: null,
      projectId: "p1",
      botMcpUrl: "http://x/mcp/bot",
      botToken: "tok",
    }),
    { managedByT3: false },
  );
});

test("registers bot and executor in the project's overrides, with credentials sensitive, keeping the user's servers", async () => {
  const t3 = fakeT3({
    mcpServers: { github: { enabled: true, transport: { type: "http", url: "https://gh", headers: [] } } },
    projectSettingsOverrides: {
      p1: {
        someSetting: 1,
        mcpServers: {
          mine: {
            enabled: true,
            transport: { type: "stdio", command: "x", env: [{ name: "KEY", value: "k", sensitive: true }] },
          },
        },
      },
      p2: { mcpServers: { other: { enabled: false } } },
    },
  });
  const result = await syncBotMcpViaT3({
    pool: t3.pool,
    environmentId: "env-nas",
    projectId: "p1",
    botMcpUrl: "https://air.ts.net/mcp/bot",
    botToken: "tok-secret",
    executor: {
      type: "http",
      url: "https://executor.sh/mcp",
      headers: { Authorization: "Bearer exec-secret", "X-Executor-Organization": "org-1" },
    },
  });
  assert.equal(result.managedByT3, true);
  assert.equal(result.managedByT3 && result.changed, true);
  const update = t3.calls.find((c) => c.tag === "server.updateSettings")!;
  assert.equal(update.environmentId, "env-nas");
  const p1 = update.payload.patch.projectSettingsOverrides.p1;
  assert.equal(p1.someSetting, 1, "the rest of the project's entry goes back as read");
  assert.deepEqual(
    p1.mcpServers.mine.transport.env,
    [{ name: "KEY", value: "", sensitive: true, valueRedacted: true }],
    "redacted secrets stay stored",
  );
  assert.deepEqual(p1.mcpServers.bot, {
    enabled: true,
    transport: {
      type: "http",
      url: "https://air.ts.net/mcp/bot",
      headers: [{ name: "Authorization", value: "Bearer tok-secret", sensitive: true }],
    },
  });
  assert.deepEqual(p1.mcpServers.executor.transport.headers, [
    { name: "Authorization", value: "Bearer exec-secret", sensitive: true },
    { name: "X-Executor-Organization", value: "org-1", sensitive: false },
  ]);
  assert.equal(update.payload.patch.projectSettingsOverrides.p2, undefined, "other projects aren't sent");
  assert.equal(update.payload.patch.mcpServers, undefined, "global servers aren't touched");
});

test("a matching fingerprint skips the write; a changed token or removed executor writes again", async () => {
  const t3 = fakeT3({ mcpServers: {}, projectSettingsOverrides: {} });
  const base = {
    pool: t3.pool,
    environmentId: "local",
    projectId: "p1",
    botMcpUrl: "http://127.0.0.1:3780/mcp/bot",
    botToken: "tok-1",
    executor: { url: "https://executor.sh/mcp", headers: { Authorization: "Bearer e" } },
  };
  const first = await syncBotMcpViaT3(base);
  assert.ok(first.managedByT3);
  const again = await syncBotMcpViaT3({ ...base, previousFingerprint: first.fingerprint });
  assert.deepEqual(again, { managedByT3: true, changed: false, fingerprint: first.fingerprint });
  assert.equal(t3.calls.filter((c) => c.tag === "server.updateSettings").length, 1);

  const rotated = await syncBotMcpViaT3({ ...base, botToken: "tok-2", previousFingerprint: first.fingerprint });
  assert.ok(rotated.managedByT3 && rotated.changed && rotated.fingerprint !== first.fingerprint);

  const noExecutor = await syncBotMcpViaT3({
    ...base,
    botToken: "tok-2",
    executor: null,
    previousFingerprint: rotated.managedByT3 ? rotated.fingerprint : null,
  });
  assert.ok(noExecutor.managedByT3 && noExecutor.changed);
  assert.deepEqual(
    Object.keys(t3.settings().projectSettingsOverrides.p1.mcpServers),
    ["bot"],
    "a stale executor is removed",
  );

  // Someone removed the entry in T3 by hand: the fingerprint alone doesn't skip the write.
  delete t3.settings().projectSettingsOverrides.p1.mcpServers.bot;
  const restored = await syncBotMcpViaT3({
    ...base,
    botToken: "tok-2",
    executor: null,
    previousFingerprint: noExecutor.managedByT3 ? noExecutor.fingerprint : null,
  });
  assert.ok(restored.managedByT3 && restored.changed);
  assert.ok(t3.settings().projectSettingsOverrides.p1.mcpServers.bot);
});

test("a failed save never echoes the token", async () => {
  const t3 = fakeT3({ mcpServers: {} }, { failUpdate: true });
  await assert.rejects(
    syncBotMcpViaT3({
      pool: t3.pool,
      environmentId: "local",
      projectId: "p1",
      botMcpUrl: "http://x/mcp/bot",
      botToken: "tok-secret",
    }),
    (error: Error & { status?: number }) => error.status === 502 && !error.message.includes("tok-secret"),
  );
});

test("rejects invalid input before calling T3", async () => {
  const t3 = fakeT3({ mcpServers: {} });
  await assert.rejects(
    syncBotMcpViaT3({ pool: t3.pool, environmentId: null, projectId: "../x y", botMcpUrl: "http://x", botToken: "t" }),
    /Invalid project/,
  );
  await assert.rejects(
    syncBotMcpViaT3({ pool: t3.pool, environmentId: null, projectId: "p", botMcpUrl: "ftp://x", botToken: "t" }),
    /http/,
  );
  await assert.rejects(
    syncBotMcpViaT3({ pool: t3.pool, environmentId: null, projectId: "p", botMcpUrl: "http://x", botToken: "" }),
    /token/,
  );
  assert.equal(t3.calls.length, 0);
});

test("clearBotMcpViaT3 removes only the Bot's servers", async () => {
  const t3 = fakeT3({
    mcpServers: {},
    projectSettingsOverrides: {
      p1: {
        mcpServers: {
          bot: t3HttpEntry({ url: "http://x", headers: { Authorization: "Bearer t" } }),
          executor: { enabled: true },
          mine: { enabled: true },
        },
      },
    },
  });
  assert.equal(await clearBotMcpViaT3({ pool: t3.pool, environmentId: "env-nas", projectId: "p1" }), true);
  assert.deepEqual(Object.keys(t3.settings().projectSettingsOverrides.p1.mcpServers), ["mine"]);
  // Nothing left to remove: no second write.
  assert.equal(await clearBotMcpViaT3({ pool: t3.pool, environmentId: "env-nas", projectId: "p1" }), true);
  assert.equal(t3.calls.filter((c) => c.tag === "server.updateSettings").length, 1);
  assert.equal(await clearBotMcpViaT3({ pool: fakeT3({}).pool, environmentId: null, projectId: "p1" }), false);
});

test("a Bot's tools sync and a save to the same project's servers never undo each other (#320)", async () => {
  const t3 = fakeT3({ mcpServers: {}, projectSettingsOverrides: {} });
  // The sync's write is held until released, as on a busy machine where it lands after the user's save.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let syncWriting!: () => void;
  const syncIsWriting = new Promise<void>((resolve) => (syncWriting = resolve));
  const syncPool: SettingsPool = {
    call: async (environmentId, tag, payload) => {
      if (tag === "server.updateSettings") {
        syncWriting();
        await held;
      }
      return t3.pool.call(environmentId, tag, payload);
    },
  };
  const mcp = createMcpServers({
    rpc: (tag, payload) => t3.pool.call(null, tag, payload),
    mcpTool: async () => null,
  });
  const sync = syncBotMcpViaT3({
    pool: syncPool,
    environmentId: "local",
    projectId: "p1",
    botMcpUrl: "http://127.0.0.1:3780/mcp/bot",
    botToken: "tok",
  });
  await syncIsWriting;
  const save = mcp.saveProject("p1", "own", { command: "own-mcp" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  await Promise.all([sync, save]);
  assert.deepEqual(Object.keys(t3.settings().projectSettingsOverrides.p1.mcpServers).sort(), ["bot", "own"]);
});

test("(#306) a new bot's project gets every MCP server of the machine switched off, the bot's own and its own settings left", async () => {
  const t3 = fakeT3({
    mcpServers: {
      github: { enabled: true, transport: { type: "http", url: "https://gh", headers: [] } },
      gmail: { enabled: false, transport: { type: "http", url: "https://gm", headers: [] } },
      bot: { enabled: true, transport: { type: "http", url: "http://x", headers: [] } },
    },
    projectSettingsOverrides: { p1: { someSetting: 1, mcpServers: { github: { enabled: true } } } },
  });
  assert.equal(await switchOffMcpServers({ pool: t3.pool, environmentId: "local", projectId: "p1" }), true);
  assert.deepEqual(t3.settings().projectSettingsOverrides.p1, {
    someSetting: 1,
    // github: the project's own setting stays; gmail: off too, so turning it on for every bot later doesn't reach this one.
    mcpServers: { github: { enabled: true }, gmail: { enabled: false } },
  });
  const writes = t3.calls.filter((call) => call.tag === "server.updateSettings").length;
  assert.equal(await switchOffMcpServers({ pool: t3.pool, environmentId: "local", projectId: "p1" }), true);
  assert.equal(t3.calls.filter((call) => call.tag === "server.updateSettings").length, writes, "nothing more to write");
  // The bot's own server registered later keeps the switches.
  await syncBotMcpViaT3({
    pool: t3.pool,
    environmentId: "local",
    projectId: "p1",
    botMcpUrl: "http://x/mcp/bot",
    botToken: "t",
  });
  assert.equal(t3.settings().projectSettingsOverrides.p1.mcpServers.gmail.enabled, false);
});

test("(#306) a T3 without MCP settings has nothing to switch off; a failed write says so without T3's words", async () => {
  assert.equal(
    await switchOffMcpServers({ pool: fakeT3({ defaultModel: null }).pool, environmentId: null, projectId: "p1" }),
    false,
  );
  const failing = fakeT3({ mcpServers: { github: { enabled: true } } }, { failUpdate: true });
  await assert.rejects(
    switchOffMcpServers({ pool: failing.pool, environmentId: null, projectId: "p1" }),
    (error: Error) => /switch the new bot's MCP servers off/.test(error.message) && !error.message.includes("Bearer"),
  );
});

test("(#306) a T3 that doesn't answer leaves the switch undone: it rejects, so the bot stays on the list to try again", async () => {
  const silent: SettingsPool = {
    call: async () => {
      throw new Error("timed out");
    },
  };
  await assert.rejects(
    switchOffMcpServers({ pool: silent, environmentId: "env-offline", projectId: "p1" }),
    (error: Error & { status?: number }) => error.status === 502 && /didn't answer/.test(error.message),
  );
  // Answering without settings is an answer: that T3 has no servers to give.
  const bare: SettingsPool = { call: async <T,>() => null as T };
  assert.equal(await switchOffMcpServers({ pool: bare, environmentId: null, projectId: "p1" }), false);
});
