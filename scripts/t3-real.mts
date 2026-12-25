// The reserve model (#423) against the T3 Code installed here: `bun run t3:real`. The tests' fake T3 (t3-rules.mts) says what we read in
// T3's bundle; this says whether it is so, before a push. No account, no model and no network: T3 runs in a network of its own
// (`unshare`), with a home of its own under /var/tmp that is deleted after, two made-up Claude accounts and a `claude` that is
// `t3-real-claude.mts`. Nothing of the T3 in use is read but its program. Where T3 isn't installed it is skipped, and says so.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createReserve } from "../server/reserve.mts";
import { wholeThread } from "../server/reserve-read.mts";
import { createReserveStore } from "../server/reserve-store.mts";
import { causeHas, T3Client } from "../server/t3rpc.mts";
import { parseModelSelection, type ModelSelection } from "../shared/model.mts";
import { quiet } from "../shared/prompt-words.mts";
import { continueId, planUnread } from "../shared/reserve.mts";
import { MAX_MESSAGE, WINDOW_ITEMS } from "./t3-rules.mts";

type Json = any;
const PORT = 45_999; // of its own network
/** A network and processes of its own: nothing of it is reached from outside, and nothing stays behind. */
const ALONE = ["--map-root-user", "--net", "--pid", "--fork", "--mount-proc", "--kill-child"];
const here = fileURLToPath(import.meta.url);

/** The folder of the installed app: the one named, or where a running AppImage is mounted. */
function installed(): string | null {
  const mounted = existsSync("/tmp") ? readdirSync("/tmp").filter((name) => name.startsWith(".mount_T3-")) : [];
  const folders = [process.env.KINBOT_T3_APP, ...mounted.map((name) => path.join("/tmp", name))];
  return (
    folders.find(
      (dir) => dir && existsSync(path.join(dir, "t3code")) && existsSync(path.join(dir, "resources", "app.asar")),
    ) ?? null
  );
}

function outside() {
  const app = installed();
  if (!app) return console.log("t3-real: skipped, no T3 Code installed here (KINBOT_T3_APP names its folder).");
  if (spawnSync("unshare", [...ALONE, "true"]).status !== 0)
    return console.log("t3-real: skipped, this system doesn't let a program have a network of its own.");
  const root = mkdtempSync("/var/tmp/kinbot-t3-real-");
  try {
    process.exitCode =
      spawnSync("unshare", [...ALONE, process.execPath, here, "--inside", root, app], {
        stdio: "inherit",
        timeout: 5 * 60_000,
        killSignal: "SIGTERM",
      }).status ?? 1;
    if (process.exitCode)
      console.log(
        readFileSync(path.join(root, "serve.log"), "utf8")
          .split("\n")
          .filter((line) => /ERROR|WARN/u.test(line))
          .slice(-20)
          .join("\n"),
      );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const said = (value: unknown) => process.env.VERBOSE && console.log("    ", value);
async function until<T>(what: string, look: () => Promise<T | false | null | undefined>, ms = 25_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`never happened: ${what}`);
}

async function inside(root: string, app: string) {
  spawnSync("ip", ["link", "set", "lo", "up"]);
  const bin = path.join(root, "bin");
  const home = path.join(root, "home");
  for (const dir of [bin, home, path.join(root, "tmp"), path.join(home, "acct1"), path.join(home, "acct2")])
    mkdirSync(dir, { recursive: true });
  const claude = path.join(path.dirname(here), "t3-real-claude.mts");
  writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${claude}" "$@"\n`, { mode: 0o755 });
  const env = {
    HOME: home,
    T3CODE_HOME: path.join(home, "t3"),
    TMPDIR: path.join(root, "tmp"),
    PATH: `${bin}:/usr/bin:/bin`,
    ELECTRON_RUN_AS_NODE: "1",
  };
  const t3 = [path.join(app, "resources/app.asar/apps/server/dist/bin.mjs")];
  const program = path.join(app, "t3code");
  const log = openSync(path.join(root, "serve.log"), "a");
  const server = spawn(program, [...t3, "serve", "--port", String(PORT), "--host", "127.0.0.1"], {
    cwd: home,
    env,
    stdio: ["ignore", log, log],
  });
  let failed = 0;
  try {
    // It answers 503 while it starts, and a key made then isn't one it knows.
    const t3Client = await until(
      "T3 is ready",
      async () => {
        const issued = spawnSync(program, [...t3, "auth", "session", "issue", "--token-only", "--ttl", "1h"], {
          cwd: home,
          env,
          encoding: "utf8",
        });
        const client = new T3Client({
          baseUrl: `http://127.0.0.1:${PORT}`,
          token: issued.stdout.trim(),
          timeoutMs: 20_000,
        });
        return client.connect().then(
          () => client,
          () => null,
        );
      },
      60_000,
    );
    const world = await meet(root, t3Client);
    for (const [name, scenario] of Object.entries(scenarios)) {
      try {
        await world.renew();
        await scenario(world);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed += 1;
        console.log(`FAIL ${name}\n     ${(error as Error).message.replaceAll("\n", "\n     ")}`);
      }
    }
  } finally {
    server.kill("SIGTERM");
    await Promise.race([new Promise((resolve) => server.once("exit", resolve)), sleep(4_000)]);
    server.kill("SIGKILL");
  }
  process.exit(failed ? 1 : 0);
}

const ONE: ModelSelection = { instanceId: "claudeAgent", model: "claude-opus-5-6" };
const TWO: ModelSelection = { instanceId: "claude_two", model: "claude-opus-5-6" };

type World = Awaited<ReturnType<typeof meet>>;
async function meet(root: string, t3: T3Client) {
  /** What T3 said of its accounts before it read any. */
  const early = (await t3.call("server.getConfig", {})).providers as Json[];
  const home = path.join(root, "home");
  await t3.call("server.updateSettings", {
    patch: {
      providerInstances: {
        claudeAgent: { driver: "claudeAgent", enabled: true, config: { homePath: path.join(home, "acct1") } },
        claude_two: { driver: "claudeAgent", enabled: true, config: { homePath: path.join(home, "acct2") } },
      },
    },
  });
  const projectId = randomUUID();
  const workspaceRoot = path.join(home, "project");
  mkdirSync(workspaceRoot);
  await t3.call("projects.mutate", {
    type: "project.create",
    commandId: randomUUID(),
    projectId,
    title: "p",
    workspaceRoot,
    createdAt: new Date().toISOString(),
  });
  await until("both accounts are ready", async () => {
    const { providers } = await t3.call("server.getConfig", {});
    return ["claudeAgent", "claude_two"].every((id) =>
      providers.some((one: Json) => one.instanceId === id && one.status === "ready"),
    );
  });
  /** How much of each plan is used, which no made-up account can say. */
  const used: Record<string, number> = { claudeAgent: 20, claude_two: 20 };
  const store = createReserveStore({ dir: mkdtempSync(path.join(root, "tmp", "reserve-")) });
  const shells = new Map<string, Json>();
  const reserve = createReserve({
    store,
    quiet,
    providers: async () =>
      (await t3.call("server.getConfig", {})).providers.map((one: Json) => ({
        ...one,
        usageLimits: { windows: [{ id: "five_hour", usedPercent: used[one.instanceId] ?? 0 }] },
      })),
    refreshLimits: async () => {},
    ownerOf: async () => ({ slug: "atlas" }),
    verdict: async () => ({ ok: true }),
    covered: () => null,
    dispatch: (command) => t3.dispatch(command, { timeoutMs: 15_000 }),
    projection: (threadId) => t3.call("orchestration.getThreadProjection", { threadId }),
    whole: (threadId) => wholeThread(t3, threadId),
    turnItem: async (threadId, itemId) =>
      (await t3.call("orchestration.getTurnItem", { threadId, itemId }))?.item ?? null,
    modelNow: async (threadId) =>
      parseModelSelection(
        (await t3.call("orchestration.getThreadProjection", { threadId, fields: ["runs"] }))?.thread?.modelSelection,
      ),
    // As the gateway does it: the bot's access level goes to T3 between the two.
    withAccess: async (_slug, threadId, send) => {
      await ready(threadId);
      return send();
    },
    setTaskModel: async () => {},
    pins: { get: async () => null, hold: async () => false, adopted: async () => false, release: async () => {} },
    paidUse: async () => ({ usd: 0, unpriced: false }),
    usd: async () => 0,
    inRoom: async () => false,
    log: said,
  });
  async function ready(threadId: string) {
    await reserve.beforeAnswer(threadId);
    await t3.dispatch({ type: "thread.runtime-mode.set", threadId, runtimeMode: "full-access" });
    await reserve.beforeWork(threadId);
  }
  t3.stream("orchestration.subscribeShell", {}, (event) => {
    for (const thread of event.snapshot?.threads ?? (event.thread ? [event.thread] : [])) shells.set(thread.id, thread);
    reserve.noticeShell(event);
  });
  await reserve.setSettings({ on: true, at: 100, plans: { claudeAgent: { model: TWO } }, bots: {} });

  const send = (threadId: string, text: string, more: object) => {
    const id = randomUUID();
    const command = { commandId: id, type: "message.dispatch", threadId, messageId: id, text, attachments: [] };
    return t3.dispatch({ ...command, ...more });
  };
  return {
    t3,
    early,
    store,
    reserve,
    shells,
    ready,
    async uses(instanceId: string, percent: number) {
      used[instanceId] = percent;
      await sleep(5_200); // the reserve asks T3 for its accounts this seldom
    },
    /** Every plan is back. */
    renew: () => store.change((state) => void (state.seen = {})),
    async chat() {
      const threadId = randomUUID();
      await t3.call("orchestration.launchThread", {
        commandId: randomUUID(),
        threadId,
        projectId,
        title: "t",
        modelSelection: ONE,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      });
      await until("the chat shows", async () => shells.has(threadId));
      return threadId;
    },
    /** A person's message, as the app sends it. */
    person: (threadId: string, text: string) =>
      send(threadId, text, {
        createdBy: "user",
        creationSource: "web",
        deliveryIntent: "steer",
        dispatchMode: { type: "start_immediately" },
      }),
    /** A notice of the gateway's, which waits behind the answer that is going. */
    notice: (threadId: string, text: string) =>
      send(threadId, text, {
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      }),
    working: (threadId: string) =>
      until("it answers", async () => shells.get(threadId)?.status === "running" && shells.get(threadId)),
    whole: (threadId: string) => wholeThread(t3, threadId) as Promise<Json>,
    /** The messages in the order they were read, with who read each. */
    async read(threadId: string) {
      const { runs, messages } = (await wholeThread(t3, threadId)) as Json;
      said(
        runs.map((run: Json) => [run.ordinal, run.status, run.queueHeld, run.modelSelection.instanceId]).join(" | "),
      );
      return runs
        .filter((run: Json) => run.startedAt)
        .toSorted((a: Json, b: Json) => a.startedAt.localeCompare(b.startedAt))
        .map((run: Json) => {
          const text: string = messages.find((one: Json) => one.id === run.userMessageId)?.text ?? "";
          return { text, by: run.modelSelection.instanceId as string, status: run.status as string };
        });
    },
  };
}
const order = (read: { text: string; by: string }[]) =>
  read.map(({ text, by }) => [text.startsWith("[Kinbot]") ? "kinbot" : text.split(" ").slice(0, 2).join(" "), by]);

const scenarios: Record<string, (w: World) => Promise<void>> = {
  "an answer its plan stopped goes on in the reserve, before what was queued behind it, with what its calls returned":
    async (w) => {
      const id = await w.chat();
      await w.person(id, "ASK MAIL STOP");
      await w.working(id);
      await w.notice(id, "SECOND did the e-mail go?");
      const read = await until("both are answered", async () => {
        const all = await w.read(id);
        return all.length === 3 && all.at(-1)!.status === "completed" && all;
      });
      assert.deepEqual(order(read), [
        ["ASK MAIL", "claudeAgent"],
        ["kinbot", "claude_two"],
        ["SECOND did", "claude_two"],
      ]);
      assert.match(read[1]!.text, /send_email.*sent id 1/u);
      const state = await w.store.state();
      assert.deepEqual([state.moves[id]?.step, state.moves[id]?.next], ["there", undefined]);
      assert.deepEqual(
        state.events[id]?.map((event) => event.kind),
        ["switched"],
      );
    },

  "it stops there too: it goes on in its own model": async (w) => {
    const id = await w.chat();
    await w.person(id, "ASK MAIL STOP");
    await until("it went", async () => (await w.read(id)).length === 2 && w.shells.get(id)?.status === "completed");
    await w.ready(id);
    await w.renew(); // while it is on the reserve
    await w.person(id, "ASK MAIL STOP-TWO");
    const read = await until("it came back", async () => {
      const all = await w.read(id);
      return all.length === 4 && all.at(-1)!.status === "completed" && all;
    });
    assert.deepEqual(order(read).at(-1), ["kinbot", "claudeAgent"]);
    assert.deepEqual(w.shells.get(id)?.modelSelection.instanceId, "claudeAgent");
    assert.equal((await w.store.state()).moves[id], undefined);
  },

  "with both out the message is kept, and it goes once when the plan is back": async (w) => {
    await w.uses("claude_two", 100);
    try {
      const id = await w.chat();
      await w.person(id, "ASK MAIL STOP");
      await until("it waits", async () => (await w.reserve.view()).threads[id]?.waiting);
      await w.reserve.tick();
      assert.equal((await w.read(id)).length, 1);
      await w.renew();
      await w.reserve.tick();
      await until("it went on", async () => {
        const all = await w.read(id);
        return all.length === 2 && all[1]!.status === "completed";
      });
      await w.reserve.tick();
      assert.deepEqual(order(await w.read(id)).slice(1), [["kinbot", "claudeAgent"]]);
    } finally {
      await w.uses("claude_two", 20);
    }
  },

  "a call that was cut waits for a person; what they write is read after the note, and so is what was queued": async (
    w,
  ) => {
    const id = await w.chat();
    await w.person(id, "ASK CUT STOP");
    await w.working(id);
    await w.notice(id, "SECOND did the e-mail go?");
    const waits = await until("it waits", async () => (await w.reserve.view()).threads[id]?.waiting);
    assert.deepEqual(waits.unsure, ["mcp__gmail__send_email"]);
    await w.uses("claudeAgent", 100);
    try {
      await w.ready(id);
      await w.person(id, "THIRD go on");
      const read = await until("all are answered", async () => {
        const all = await w.read(id);
        return (
          all.some(({ text }: { text: string }) => text.startsWith("THIRD")) &&
          w.shells.get(id)?.status === "completed" &&
          all
        );
      });
      assert.deepEqual(order(read).slice(0, 2), [
        ["ASK CUT", "claudeAgent"],
        ["kinbot", "claude_two"],
      ]);
      assert.ok(order(read).every(([, by], at) => at === 0 || by === "claude_two"));
      assert.match(read[1]!.text, /Nobody knows whether these calls went through: mcp__gmail__send_email/u);
    } finally {
      await w.uses("claudeAgent", 20);
    }
  },

  "an e-mail sent early in a long answer is told, though T3's window lacks it": async (w) => {
    const id = await w.chat();
    await w.person(id, "ASK MAIL READ90 STOP");
    const read = await until("it went on", async () => {
      const all = await w.read(id);
      return all.length === 2 && all[1]!.status === "completed" && all;
    });
    assert.match(read[1]!.text, /send_email/u);
    assert.ok(read[1]!.text.length < MAX_MESSAGE);
  },

  "what the tests' fake T3 says of the window, of outputs and of finished answers is so": async (w) => {
    const id = await w.chat();
    await w.person(id, "ASK MAIL READ120");
    await until("it is done", async () => w.shells.get(id)?.status === "completed");
    const window = await w.t3.call("orchestration.getThreadProjection", { threadId: id });
    assert.equal(window.turnItems.length, WINDOW_ITEMS);
    assert.equal(window.cut ?? window.hasMoreHistory, undefined, "it doesn't say that it cut");
    assert.equal(
      window.messages.some((one: Json) => one.role === "user"),
      false,
    );
    const whole = await w.whole(id);
    const mail = whole.turnItems.find((one: Json) => String(one.toolName).includes("send_email"));
    assert.deepEqual([mail.output, mail.outputOmitted], [undefined, true]);
    const { item } = await w.t3.call("orchestration.getTurnItem", { threadId: id, itemId: mail.id });
    assert.match(JSON.stringify(item.output), /sent id 1/u);
  },

  "a refused command id is refused for ever, and so is a message too long": async (w) => {
    const id = await w.chat();
    const command = {
      commandId: randomUUID(),
      type: "message.dispatch",
      threadId: id,
      messageId: continueId("x"),
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "queue_after_active" },
    };
    await assert.rejects(w.t3.dispatch({ ...command, text: "a".repeat(MAX_MESSAGE + 1) }));
    await assert.rejects(w.t3.dispatch({ ...command, text: "short" }), (error) =>
      causeHas(error, ["OrchestratorCommandPreviouslyRejectedError"]),
    );
    await w.t3.dispatch({ ...command, commandId: randomUUID(), text: "short" });
  },

  "an account T3 has said nothing of yet isn't taken for one paid by use": async (w) => {
    const silent = w.early.filter((one) => one.enabled && !one.usageLimits);
    assert.ok(silent.length, "T3 says nothing of some account when it starts");
    assert.ok(silent.every((one) => planUnread(one)));
  },
};

if (process.argv[2] === "--inside") await inside(process.argv[3]!, process.argv[4]!);
else outside();
