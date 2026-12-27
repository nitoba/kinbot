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
import { threadToTell } from "../server/reserve-read.mts";
import { holdProviderInstancesToOrg } from "../server/bot-mcp-t3.mts";
import { copyId, createRoomFolders } from "../server/room-folder.mts";
import { createRoomEngine } from "../server/room-turn.mts";
import { createRooms, type Room } from "../server/rooms.mts";
import { createReserveStore } from "../server/reserve-store.mts";
import { firstShellSnapshot } from "../server/t3-shell.mts";
import { causeHas, T3Client } from "../server/t3rpc.mts";
import { accountOf, parseModelSelection, type ModelSelection } from "../shared/model.mts";
import { quiet } from "../shared/prompt-words.mts";
import { continueId, planUnread } from "../shared/reserve.mts";
import { scheduledIn } from "../shared/scheduled-message.mts";
import { MAX_MESSAGE, WINDOW_ITEMS } from "./t3-rules.mts";

type Json = any;
const SHELL = "orchestration.subscribeShell";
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
        timeout: 9 * 60_000,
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
  const serve = () =>
    spawn(program, [...t3, "serve", "--port", String(PORT), "--host", "127.0.0.1"], {
      cwd: home,
      env,
      stdio: ["ignore", log, log],
    });
  const answers = () =>
    until(
      "T3 answers",
      () =>
        fetch(`http://127.0.0.1:${PORT}/`).then(
          () => true,
          () => false,
        ),
      60_000,
    );
  let server = serve();
  const stop = async () => {
    server.kill("SIGTERM");
    await Promise.race([new Promise((resolve) => server.once("exit", resolve)), sleep(4_000)]);
    server.kill("SIGKILL");
  };
  let failed = 0;
  try {
    // A key is asked for only once it answers: before, the program that makes one takes the home for itself, and the server gives up.
    await answers();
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
    const world = await meet(root, t3Client, async () => {
      await stop();
      server = serve();
      await answers();
      await until(
        "T3 is back",
        () =>
          t3Client.connect().then(
            () => true,
            () => false,
          ),
        60_000,
      );
    });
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
    await stop();
  }
  process.exit(failed ? 1 : 0);
}

const ONE: ModelSelection = { instanceId: "claudeAgent", model: "claude-opus-5-6" };
const TWO: ModelSelection = { instanceId: "claude_two", model: "claude-opus-5-6" };

type World = Awaited<ReturnType<typeof meet>>;
async function meet(root: string, t3: T3Client, startAgain: () => Promise<void>) {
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
  const project = async (name: string) => {
    const projectId = randomUUID();
    const workspaceRoot = path.join(home, name);
    mkdirSync(workspaceRoot);
    await t3.call("projects.mutate", {
      type: "project.create",
      commandId: randomUUID(),
      projectId,
      title: "p",
      workspaceRoot,
      createdAt: new Date().toISOString(),
    });
    return projectId;
  };
  const projectId = await project("project");
  await until("both accounts are ready", async () => {
    const { providers } = await t3.call("server.getConfig", {});
    return ["claudeAgent", "claude_two"].every((id) =>
      providers.some((one: Json) => one.instanceId === id && one.status === "ready"),
    );
  });
  /** How much of each plan is used, which no made-up account can say. */
  const used: Record<string, number> = { claudeAgent: 20, claude_two: 20 };
  const dir = mkdtempSync(path.join(root, "tmp", "reserve-"));
  let store = createReserveStore({ dir });
  const rooms = new Set<string>();
  /** The gateway stops as it sends its next message, before T3 has it or after. */
  let stops: "before" | "after" | null = null;
  let alive = {};
  const shells = new Map<string, Json>();
  const start = () => {
    const mine = (alive = {});
    return createReserve({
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
      dispatch: async (command) => {
        const when = (command as Json).type === "message.dispatch" ? stops : null;
        if (when) stops = null;
        if (mine === alive && when !== "before") await t3.dispatch(command, { timeoutMs: 15_000 });
        if (when) alive = {};
        if (mine !== alive) await new Promise(() => {});
      },
      projection: (threadId) => t3.call("orchestration.getThreadProjection", { threadId }),
      whole: (threadId) => threadToTell(t3, threadId),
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
      inRoom: async (threadId) => rooms.has(threadId),
      log: said,
    });
  };
  let reserve = start();
  async function ready(threadId: string) {
    await reserve.beforeAnswer(threadId);
    await t3.dispatch({ type: "thread.runtime-mode.set", threadId, runtimeMode: "full-access" });
    await reserve.beforeWork(threadId);
  }
  const listen = () =>
    t3
      .stream(SHELL, {}, (event) => {
        for (const thread of event.snapshot?.threads ?? (event.thread ? [event.thread] : []))
          shells.set(thread.id, thread);
        reserve.noticeShell(event);
      })
      .done.catch(() => {}); // it ends with T3
  void listen();
  await reserve.setSettings({ on: true, at: 100, plans: { claudeAgent: { model: TWO } }, bots: {} });

  const send = (threadId: string, text: string, more: object) => {
    const id = randomUUID();
    const command = { commandId: id, type: "message.dispatch", threadId, messageId: id, text, attachments: [] };
    return t3.dispatch({ ...command, ...more });
  };
  return {
    t3,
    tmp: path.join(root, "tmp"),
    early,
    projectId,
    rooms,
    get store() {
      return store;
    },
    get reserve() {
      return reserve;
    },
    /** The gateway stops with its next message, and starts again after `then`. */
    async stopsAt(when: "before" | "after", then: () => Promise<unknown>) {
      stops = when;
      await then();
      await until("it stopped", async () => !stops);
      await sleep(1_500);
      store = createReserveStore({ dir });
      reserve = start();
      reserve.noticeShell({ kind: "snapshot", snapshot: { threads: [...shells.values()] } });
      await reserve.idle();
    },
    async interrupt(threadId: string) {
      const runId = shells.get(threadId).activeRunId;
      await t3.dispatch({ type: "run.interrupt", threadId, runId });
      await until("it is interrupted", async () => !shells.get(threadId)?.activeRunId);
    },
    shells,
    ready,
    /** T3 is switched off and on again, as an update does. */
    async startAgain() {
      await startAgain();
      void listen();
    },
    async uses(instanceId: string, percent: number) {
      used[instanceId] = percent;
      await sleep(5_200); // the reserve asks T3 for its accounts this seldom
    },
    /** Every plan is back. */
    renew: () => store.change((state) => void (state.seen = {})),
    project,
    accounts: async () => (await t3.call("server.getSettings", {})).providerInstances as Record<string, Json>,
    /** Its routines now. */
    async tasks(): Promise<Json[]> {
      let handle: ReturnType<typeof t3.stream> | undefined;
      return new Promise<Json[]>((resolve, reject) => {
        handle = t3.stream("scheduledTasks.subscribe", {}, (event) => event.tasks && resolve(event.tasks));
        handle.done.catch(reject);
      }).finally(() => handle?.cancel());
    },
    async chat(inProject = projectId, modelSelection = ONE) {
      const threadId = randomUUID();
      await t3.call("orchestration.launchThread", {
        commandId: randomUUID(),
        threadId,
        projectId: inProject,
        title: "t",
        modelSelection,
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
    notice: (threadId: string, text: string, more: object = {}) =>
      send(threadId, text, {
        ...more,
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      }),
    working: (threadId: string) =>
      until("it answers", async () => shells.get(threadId)?.status === "running" && shells.get(threadId)),
    whole: (threadId: string) => threadToTell(t3, threadId) as Promise<Json>,
    /** The messages in the order they were read, with who read each. */
    async read(threadId: string) {
      const { runs, messages } = (await threadToTell(t3, threadId)) as Json;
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
/** A room of two bots, and the folder it may be given, as the gateway has them. */
function roomWorld(w: World, more: Partial<Parameters<typeof createRoomFolders>[0]> = {}) {
  const root = mkdtempSync(path.join(w.tmp, "room-folder-"));
  const folder = path.join(root, "it's a $project");
  mkdirSync(folder);
  const members = ["alpha", "beta"].map((slug) => ({ slug, name: slug }));
  const store = createRooms({ file: path.join(root, "rooms.json") });
  const folders = createRoomFolders({
    rooms: store,
    enabled: async () => true,
    isolated: () => false,
    alone: async () => true,
    refuse: async () => null,
    here: async () => true,
    modelOf: async () => ONE,
    projectOf: async () => w.projectId,
    rpc: async () => w.t3,
    exclusive: (change) => change(),
    forget: async () => {},
    threads: async () => (await firstShellSnapshot<Json>((payload, on) => w.t3.stream(SHELL, payload, on))).threads,
    tasks: w.tasks,
    startsFresh: async () => true,
    log: said,
    ...more,
  });
  let alive = {};
  const gateway = () => {
    const mine = (alive = {});
    const only = <T,>(asked: () => Promise<T>) => (mine === alive ? asked() : new Promise<never>(() => {}));
    return createRoomEngine({
      rooms: store,
      rpc: {
        call: (tag: string, payload: object) => only(() => w.t3.call(tag, payload)),
        dispatch: (command: object) => only(() => w.t3.dispatch(command)),
      },
      bots: async () =>
        new Map(members.map((bot) => [bot.slug, { ...bot, projectId: w.projectId, mainThreadId: null }])),
      defaults: async () => ({ model: ONE, runtimeMode: "full-access" }),
      folders,
      pollMs: 100,
      log: said,
    });
  };
  /** `gateway`: another one on the same rooms; the one before it is gone. */
  return { folder, members, store, folders, engine: gateway(), gateway };
}
/** A copy goes some looks after nothing uses it. */
const copyGoes = (w: World, { tidy }: { tidy: () => Promise<void> }, copy: string) =>
  until("the copy goes", async () => (await tidy(), !(copy in (await w.accounts()))));
const order = (read: { text: string; by: string }[]) =>
  read.map(({ text, by }) => [text.startsWith("[Kinbot]") ? "kinbot" : text.split(" ").slice(0, 2).join(" "), by]);

/** `count` messages were read, and nothing goes on. */
const settled = (w: World, id: string, count: number) =>
  until(`${count} messages are read`, async () => {
    const all = await w.read(id);
    return all.length >= count && !w.shells.get(id)?.activeRunId && all.at(-1)!.status !== "running" && all;
  });
const answered = (w: World, id: string, words: string) =>
  until(`"${words}" is answered`, async () => {
    const all = await w.read(id);
    return (
      all.some(({ text }: { text: string }) => text.startsWith(words)) &&
      w.shells.get(id)?.status === "completed" &&
      all
    );
  });
async function stopped(w: World, when: "before" | "after") {
  const id = await w.chat();
  await w.stopsAt(when, async () => {
    await w.person(id, "ASK MAIL STOP");
    await w.working(id);
    await w.notice(id, "SECOND did it go?");
  });
  await w.reserve.tick();
  await settled(w, id, 3);
  await w.reserve.tick();
  assert.deepEqual(order(await w.read(id)), [
    ["ASK MAIL", "claudeAgent"],
    ["kinbot", "claude_two"],
    ["SECOND did", "claude_two"],
  ]);
  const state = await w.store.state();
  assert.deepEqual([state.moves[id]?.step, state.moves[id]?.next, state.kept[id]], ["there", undefined, undefined]);
}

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
      assert.match(read[1]!.text, /"app":"gmail","action":"send_email".*Nobody knows whether it went through/u);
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

  "the gateway stops right before T3 takes the message that goes on: it goes once": (w) => stopped(w, "before"),
  "the gateway stops right after T3 took it: it goes once": (w) => stopped(w, "after"),

  "'Go back now' with a message queued: the note is read before it": async (w) => {
    const id = await w.chat();
    await w.person(id, "ASK MAIL STOP");
    await settled(w, id, 2);
    await w.ready(id);
    await w.renew();
    await w.person(id, "ASK CUT STOP-TWO");
    await w.working(id);
    await w.notice(id, "SECOND did the e-mail go?");
    await until("it waits", async () => (await w.reserve.view()).threads[id]?.waiting);
    await w.reserve.goBack(id);
    await w.ready(id);
    await w.person(id, "THIRD go on");
    const read = order(await answered(w, id, "THIRD"));
    const last = (words: string) => read.findLastIndex(([text]) => text!.startsWith(words));
    assert.equal(read[last("kinbot")]![1], "claudeAgent");
    assert.ok(last("kinbot") < last("SECOND"), JSON.stringify(read));
    assert.equal(w.shells.get(id)?.modelSelection.instanceId, "claudeAgent");
  },

  "an e-mail of an older answer that was cut is told, though its run left T3's window": async (w) => {
    const id = await w.chat();
    await w.person(id, "ASK MAIL WAIT");
    await w.working(id);
    await sleep(700);
    await w.interrupt(id);
    await w.person(id, "ASK READ90");
    await settled(w, id, 2);
    const window = await w.t3.call("orchestration.getThreadProjection", { threadId: id });
    assert.deepEqual(
      window.runs.map((run: Json) => run.ordinal),
      [2],
      "the fake T3 drops it too",
    );
    await w.uses("claudeAgent", 100);
    try {
      await w.ready(id);
      await w.person(id, "THIRD go on");
      const read = await answered(w, id, "THIRD");
      assert.match(read.find((one: Json) => one.text.startsWith("[Kinbot]"))?.text ?? "", /send_email.*sent id 1/u);
    } finally {
      await w.uses("claudeAgent", 20);
    }
  },

  "a room's answer goes on, and the room's own message takes it back with the note": async (w) => {
    const id = await w.chat();
    w.rooms.add(id);
    await w.person(id, "ASK MAIL STOP");
    await w.working(id);
    const runId = w.shells.get(id).activeRunId;
    await until("it stopped", async () => w.shells.get(id)?.status === "failed");
    assert.equal(await w.reserve.goOn(id, runId, { mayKeep: true, record: async () => {} }), "go");
    await settled(w, id, 2);
    await w.person(id, "ASK MAIL WAIT");
    await w.working(id);
    await sleep(700);
    await w.interrupt(id);
    await w.renew();
    await w.ready(id);
    const note = await w.reserve.carry(id);
    assert.equal(note?.modelSelection?.instanceId, "claudeAgent");
    assert.match(note!.text, /send_email.*sent id 1/u);
    await w.notice(id, `${note!.text}\n\nTHIRD from the room`, { modelSelection: note!.modelSelection });
    await note!.done();
    await settled(w, id, 4);
    assert.equal(w.shells.get(id).modelSelection.instanceId, "claudeAgent");
    const state = await w.store.state();
    assert.deepEqual([state.moves[id], state.owed[id]], [undefined, undefined]);
  },

  "the id of a routine's message says which routine": async (w) => {
    const id = await w.chat();
    const { task } = await w.t3.call("scheduledTasks.upsert", {
      commandId: randomUUID(),
      projectId: w.projectId,
      threadId: id,
      title: "r",
      prompt: "ASK READ1",
      enabled: true,
      schedule: { type: "interval", everyMs: 86_400_000 },
      modelSelection: ONE,
      runtimeMode: "full-access",
      interactionMode: "default",
      threadMode: "continue",
      workspaceStrategy: { type: "root" },
    });
    await w.t3.call("scheduledTasks.runNow", { id: task.id });
    await settled(w, id, 1);
    assert.equal(scheduledIn((await w.whole(id)).runs[0].userMessageId), task.id);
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

  "a room's folder loads in the room's conversation, no other one is cut or changed, and it can be taken away": async (
    w,
  ) => {
    const { folder, members, store, folders, engine } = roomWorld(w);
    const texts = async (threadId: string) =>
      ((await threadToTell(w.t3, threadId)) as Json).turnItems
        .filter((item: Json) => item.type === "assistant_message")
        .map((item: Json) => item.text as string);
    const session = async (id: string) =>
      (await w.t3.call("orchestration.getThreadProjection", { threadId: id })).providerSessions.map((one: Json) => [
        one.id,
        one.status,
      ]);
    const other = await w.chat();
    await w.notice(other, "ASK HOW");
    await answered(w, other, "ASK HOW");
    const before = await session(other);

    let room: Room = await store.create({ name: "site", members });
    const say = async () => {
      const { turn } = await engine.send(room.id, { text: "ASK HOW" });
      await until("the room answers", async () => {
        const now = (await store.get(room.id))!.turns.find((one) => one.id === turn.id)!;
        return !["queued", "running"].includes(now.status);
      });
      const { threadId } = (await store.get(room.id))!.members[0]!;
      const [given, loads, resumed] = JSON.parse((await texts(threadId!)).at(-1)!);
      return { threadId: threadId!, folder: given.includes(folder), loads, resumed };
    };
    const first = await say();
    assert.deepEqual([first.folder, first.loads], [false, null]);
    room = await folders.set(room, folder);
    const { threadId, ...loaded } = await say();
    assert.deepEqual(loaded, { folder: true, loads: "1", resumed: true }, "the same conversation goes on");
    const copy = copyId(ONE.instanceId, folder);
    assert.equal(w.shells.get(threadId).modelSelection.instanceId, copy);
    assert.deepEqual(await session(other), before, "the other conversation's session is the one it had");

    room = await folders.set(room, null);
    const gone = await say();
    assert.deepEqual([gone.folder, gone.loads, gone.resumed], [false, null, false], "it starts over");
    await copyGoes(w, folders, copy);
    assert.equal((await say()).folder, false, "and goes on after the account went");
  },

  "a room's copy stays for a message in the queue, and a routine or another conversation on it goes back": async (
    w,
  ) => {
    const { folder, members, store, folders } = roomWorld(w);
    const copy = copyId(ONE.instanceId, folder);
    let room = await folders.set(await store.create({ name: "queue", members }), folder);
    const threadId = await w.chat();
    room = await store.setMember(room.id, "alpha", { threadId, status: "ready" });
    await w.person(threadId, "ASK WAIT");
    await w.working(threadId);
    const { selection, sent, over } = (await folders.turn(room, room.members[0]!))!;
    assert.equal(selection!.instanceId, copy);
    await w.notice(threadId, "ASK HOW", { modelSelection: selection });
    await sent?.();
    over!();
    room = await folders.set(room, null);
    for (let look = 0; look < 3; look++) await folders.tidy();
    assert.ok(copy in (await w.accounts()), "the queued message is on it, though T3 lists the account before");
    await w.interrupt(threadId);
    await answered(w, threadId, "ASK HOW");

    const other = await w.chat();
    await w.notice(other, "ASK HOW", { modelSelection: selection });
    await answered(w, other, "ASK HOW");
    const task = { projectId: w.projectId, prompt: "p", schedule: { type: "interval", everyMs: 36_000_000 } };
    const { task: made } = await w.t3.call("scheduledTasks.upsert", {
      ...task,
      commandId: randomUUID(),
      title: "r",
      modelSelection: selection,
      enabled: false,
      threadId: null,
      threadMode: "new_thread",
      sendMode: "auto",
      workspaceStrategy: { type: "root" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
    });
    await folders.tidy();
    const { updatedAt: _was, ...before } = made;
    const { updatedAt: _is, ...after } = (await w.tasks()).find((one: Json) => one.id === made.id)!;
    assert.deepEqual(after, { ...before, modelSelection: ONE }, "nothing else of it changed");
    for (const id of [threadId, other])
      await until("it is back", async () => w.shells.get(id).modelSelection.instanceId === ONE.instanceId);
    await copyGoes(w, folders, copy);
  },

  "a copy isn't used where its account is off, nor by another organization's bots, and goes with its account": async (
    w,
  ) => {
    const held: Promise<unknown>[] = [];
    const theirs = await w.project("theirs");
    const pool = { call: (_at: unknown, tag: string, payload: object) => w.t3.call(tag, payload) };
    const { folder, members, store, folders } = roomWorld(w, {
      // As the gateway holds a bot of another organization, which may use the second account alone.
      made: () =>
        void held.push(
          holdProviderInstancesToOrg({
            pool: pool as never,
            environmentId: "local",
            projectId: theirs,
            instances: [],
            allowed: (ids) => new Set(ids.filter((id) => accountOf(id) === TWO.instanceId)),
            held: null,
          }),
        ),
    });
    const THREE = { ...ONE, instanceId: "claude_three" };
    const { claudeAgent } = await w.accounts();
    const change = (providerInstanceMutation: object) =>
      w.t3.call("server.updateSettings", { patch: {}, providerInstanceMutation });
    await change({ operation: "upsert", instanceId: THREE.instanceId, instance: claudeAgent });
    const threadId = await w.chat();
    await w.t3.dispatch({ type: "thread.model-selection.set", threadId, modelSelection: THREE });
    let room = await folders.set(await store.create({ name: "off", members }), folder);
    room = await store.setMember(room.id, "alpha", { threadId, status: "ready" });
    const override = (providerInstances: object) =>
      w.t3.call("server.updateSettings", {
        patch: { projectSettingsOverrides: { [w.projectId]: { providerInstances } } },
      });
    await override({ [THREE.instanceId]: { enabled: false } });
    const refused = (await folders.turn(room, room.members[0]!))!;
    assert.deepEqual([refused.folder, refused.selection], [folder, undefined]);
    await override({});

    const copy = copyId(THREE.instanceId, folder);
    const { selection, over } = (await folders.turn(room, room.members[0]!))!;
    assert.equal(selection!.instanceId, copy);
    await Promise.all(held);
    const foreign = await w.chat(theirs, TWO);
    await assert.rejects(w.notice(foreign, "ASK HOW", { modelSelection: selection }), /disabled for project/);
    await w.notice(threadId, "ASK HOW", { modelSelection: selection });
    over!();
    await answered(w, threadId, "ASK HOW");

    await change({ operation: "remove", instanceId: THREE.instanceId });
    await copyGoes(w, folders, copy); // though a conversation is on it, and the room has the folder
  },

  "T3 is started again in the middle of a room's answer: what it goes on with by itself is the answer, and nobody is asked twice":
    async (w) => {
      const { members, store, engine, gateway } = roomWorld(w);
      const room = await store.create({ name: "again", members });
      const turnOf = async (at: number) => (await store.get(room.id))!.turns[at]!;
      const begins = async (at: number, by: typeof engine) => {
        await by.send(room.id, { text: "ASK MAIL WAIT" });
        const threadId = await until("it is asked", async () => (await store.get(room.id))!.members[0]!.threadId);
        await until(
          "it answers",
          async () => (await turnOf(at)).runs[0]?.runId && w.shells.get(threadId)?.status === "running",
        );
        await sleep(700); // the e-mail went
        return threadId;
      };
      const ends = async (at: number, threadId: string) => {
        const turn = await until(
          "the room has the answer",
          async () => {
            const now = await turnOf(at);
            return now.status !== "running" && now;
          },
          40_000,
        );
        const { runs, messages } = await w.whole(threadId);
        said(
          runs.map((run: Json) => [
            run.ordinal,
            run.status,
            run.completedAt,
            run.requestedAt,
            run.restartContinuationOfRunId,
          ]),
        );
        assert.deepEqual([turn.status, turn.runs.map(({ status }) => status)], ["done", ["replied"]]);
        const asked = messages.filter((one: Json) => String(one.text).includes("ASK MAIL"));
        assert.equal(asked.length, at + 1, "the room asked once each time");
        assert.equal(runs.at(-1).restartContinuationOfRunId, runs.at(-2).id);
      };
      const threadId = await begins(0, engine);
      await w.startAgain();
      await ends(0, threadId);

      // Kinbot too, as with the computer: somebody says to go on from here as soon as both are back.
      await begins(1, engine);
      const second = gateway();
      await store.interruptRunning();
      await w.startAgain();
      await second.resume(room.id, (await turnOf(1)).id);
      await ends(1, threadId);
    },

  "an account T3 has said nothing of yet isn't taken for one paid by use": async (w) => {
    const silent = w.early.filter((one) => one.enabled && !one.usageLimits);
    assert.ok(silent.length, "T3 says nothing of some account when it starts");
    assert.ok(silent.every((one) => planUnread(one)));
  },
};

if (process.argv[2] === "--inside") await inside(process.argv[3]!, process.argv[4]!);
else outside();
