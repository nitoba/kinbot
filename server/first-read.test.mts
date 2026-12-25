// (#387) A store's first read that began before a save and ended after it never puts the old state back: not in memory, and not
// on the disk with the save after it. One race per store, each with its first read held until a save has had time to finish.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { RequestAnswer } from "../shared/room-people.mts";
import { EN_SERVER_ERRORS } from "../shared/i18n/en/server-errors.mts";
import { createUsageLedger, type UsageEntry } from "./bot-usage.mts";
import { createTelegramConfig } from "./channel-config.mts";
import { createWhatsAppConfig } from "./channel-whatsapp-config.mts";
import { createDashboard } from "./dashboard.mts";
import { createDataWatch } from "./data-watch.mts";
import { firstRead, keepTrying, readObject, saidToOwner } from "./first-read.mts";
import { createOAuthSignIn, type OAuthSignInDeps } from "./oauth-signin.mts";
import { createPersonSeen } from "./person-seen.mts";
import { createPlanUsage, createRateSource } from "./plan-usage.mts";
import { createPrivateMemory } from "./private-memory.mts";
import { createPushStore } from "./push.mts";
import { createAccessStore, hashPassword } from "./remote-access.mts";
import { createAnswerStore } from "./request-answers.mts";
import { createRoomDiscussions } from "./room-discussions.mts";
import { createRooms, type BotIdentity, type Room } from "./rooms.mts";
import { createRoutinePrefs } from "./routine-alerts.mts";
import { dropSetAside } from "./set-aside.mts";
import { createSpendGuard } from "./spend.mts";
import { testDir } from "./testdirs.mts";
import { createTelemetry } from "./telemetry.mts";
import { createThreadMeta } from "./thread-meta.mts";
import { createToRead } from "./to-read.mts";

const AT = "2026-12-20T12:00:00.000Z";
const NOW = Date.parse(AT);

async function folder(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "first-read-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** The first read of `file` from now on: it reads what is there at once, and hands it over only on `release`. */
function holdFirstRead(t: TestContext, file: string) {
  const real = fs.readFile;
  let release!: () => void;
  let begin!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const begun = new Promise<void>((resolve) => (begin = resolve));
  let first = true;
  fs.readFile = (async (...args: Parameters<typeof real>) => {
    const reading = real.apply(fs, args).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    if (first && args[0] === file) {
      first = false;
      await reading;
      begin();
      await held;
    }
    const result = await reading;
    if ("error" in result) throw result.error;
    return result.value;
  }) as typeof real;
  t.after(() => {
    release();
    fs.readFile = real;
  });
  return { begun, release };
}

/** `read` begins first and ends after `save`, or `save` waited for it (then it gets a moment, and goes on once it is over). */
async function race(t: TestContext, file: string, read: () => Promise<unknown>, save: () => Promise<unknown>) {
  const { begun, release } = holdFirstRead(t, file);
  const reading = read();
  await begun;
  const saving = save();
  await Promise.race([saving, new Promise((resolve) => setTimeout(resolve, 100))]);
  release();
  await Promise.all([reading, saving]);
}

type Opened = {
  /** A read a page makes. */
  read: () => Promise<unknown>;
  save: (n: 1 | 2) => Promise<unknown>;
  /** What is kept of the two saves, sorted. */
  kept: () => Promise<unknown>;
};
type Store = { seed?: unknown; open: (file: string) => Opened | Promise<Opened>; both: unknown };

const both = ["1", "2"];
const usage = (n: number): UsageEntry => ({
  key: `${n}`,
  day: AT.slice(0, 10),
  bot: "scout",
  source: "you",
  model: "m",
  input: 1,
  cached: 0,
  cacheWrite: 0,
  output: 0,
});
const chat = {
  id: "dm_1",
  privateChat: { slug: "scout", personId: "p", orgId: "o" },
  turns: [{ status: "running" }],
} as unknown as Room;
const member = { slug: "scout", name: "Scout" } as BotIdentity;

/** A push subscription, and a Telegram bot with its token. */
const endpoint = (n: number) => `https://push.example/sub/${n}`;
const token = (letter: string) => `123456789:${letter.repeat(35)}`;
const bot = (id: string) => ({ id, username: `${id}_bot`, name: id });

const STORES: Record<string, Store> = {
  "push subscriptions": {
    open: (file) => {
      const store = createPushStore({ file, generateKeys: () => ({ publicKey: "a", privateKey: "b" }) });
      const has = (n: number) => store.has(endpoint(n)).then((yes) => (yes ? [`${n}`] : []));
      return {
        read: () => store.publicKey(),
        save: (n) =>
          store.subscribe({
            endpoint: endpoint(n),
            keys: { p256dh: "p256dh-value-1234567890", auth: "auth-value-1234" },
          }),
        kept: async () => [...(await has(1)), ...(await has(2))],
      };
    },
    both,
  },
  "spend caps": {
    open: (file) => {
      const guard = createSpendGuard({
        file,
        ledger: { entries: async () => [] },
        refresh: async () => {},
        prices: async () => ({}),
        tasks: async () => [],
        tasksOfBot: async () => [],
        ownerOf: async () => null,
        t3: { setTaskEnabled: async () => {}, interrupt: async () => {} },
        notify: async () => {},
        zone: async () => "UTC",
        now: () => NOW,
      });
      return {
        read: () => guard.mayRun("task"),
        save: (n) => (n === 1 ? guard.setCap({ kind: "bot", bot: "scout" }, 5) : guard.setStallMinutes(33)),
        kept: async () => {
          const saved = JSON.parse(await fs.readFile(file, "utf8"));
          return [Object.keys(saved.caps).length, (await guard.view()).stallMinutes];
        },
      };
    },
    both: [1, 33],
  },
  dashboard: {
    open: (file) => {
      const store = createDashboard({ file });
      return {
        read: () => store.view(),
        save: (n) => store.addTab(`${n}`),
        kept: async () => (await store.view()).tabs.map((tab) => tab.name).toSorted(),
      };
    },
    both,
  },
  "routine alerts": {
    open: (file) => {
      const store = createRoutinePrefs({ file });
      return {
        read: () => store.all(),
        save: (n) => store.set(`${n}`, { bot: "scout" }),
        kept: async () => Object.keys(await store.all()).toSorted(),
      };
    },
    both,
  },
  "private memory": {
    open: (file) => {
      const store = createPrivateMemory({
        file,
        chats: async () => [chat],
        othersRunning: async () => false,
        remember: async () => ({ result: "saved", message: "" }),
        now: () => NOW,
      });
      return {
        read: () => store.list(chat.id),
        save: (n) => store.hold("scout", { text: `${n}` }),
        kept: async () => (await store.list(chat.id)).map((one) => one.text).toSorted(),
      };
    },
    both,
  },
  "what a person has seen": {
    open: (file) => {
      const store = createPersonSeen({ file, now: () => NOW });
      return {
        read: () => store.get("ana"),
        save: (n) => store.mark("ana", `room-${n}`),
        kept: async () => Object.keys(await store.get("ana")).toSorted(),
      };
    },
    both: ["room-1", "room-2"],
  },
  "who answered a request": {
    open: (file) => {
      const store = createAnswerStore({ file, now: () => NOW });
      const by: RequestAnswer["by"] = { personId: "ana", name: "Ana", serverOwner: false };
      return {
        read: () => store.get("1"),
        save: (n) => store.claim(`${n}`, { roomId: "room", at: AT, by }),
        kept: async () => (await store.recent("room", 1000)).map(([key]) => key).toSorted(),
      };
    },
    both,
  },
  "results to read": {
    open: (file) => {
      const store = createToRead({ file, now: () => AT });
      return {
        read: () => store.list(),
        save: (n) =>
          store.add({ taskId: `${n}`, title: "t", bot: "scout", threadId: "th", runId: `${n}`, at: AT, text: "done" }),
        kept: async () => (await store.list()).map((item) => item.taskId).toSorted(),
      };
    },
    both,
  },
  "plan and usage choices": {
    open: (file) => {
      const plan = createPlanUsage({
        file,
        entries: async () => [],
        prices: async () => ({}),
        zone: async () => "UTC",
        rate: async () => ({ usdBrl: 5, at: AT, source: "live" }),
      });
      return {
        read: () => plan.thresholds(),
        save: (n) => plan.update(n === 1 ? { unit: "brl" } : { warnAt: 70 }),
        kept: async () => {
          const { unit, warnAt } = await plan.settings();
          return [unit, warnAt];
        },
      };
    },
    both: ["brl", 70],
  },
  "a chat's reactions and calls": {
    open: (file) => {
      const store = createThreadMeta({ file });
      return {
        read: () => store.get("thread"),
        save: (n) => store.addVoiceCall({ threadId: "thread", seconds: 10 * n }),
        kept: async () => (await store.get("thread")).voiceCalls.map((call) => call.seconds),
      };
    },
    both: [10, 20],
  },
  "remote access": {
    open: (file) => {
      const store = createAccessStore(file);
      return {
        read: () => store.read(),
        save: (n) =>
          store.update(
            n === 1
              ? { password: { salt: "c2FsdA==", hash: "aa".repeat(22), setAt: AT } }
              : { tunnel: { enabled: true } },
          ),
        kept: async () => Object.keys(await store.read()).toSorted(),
      };
    },
    both: ["password", "tunnel"],
  },
  "room discussions": {
    open: async (file) => {
      const root = path.dirname(file);
      const rooms = createRooms({ file: path.join(root, "rooms.json") });
      const channel = (await rooms.list())[0] ?? (await rooms.create({ name: "Team", members: [member] }));
      const store = createRoomDiscussions({ rooms, root, file, now: () => AT });
      const opener = { kind: "user" } as Parameters<typeof store.open>[0]["opener"];
      return {
        read: () => store.followOf("none"),
        save: (n) => store.open({ parentRoomId: channel.id, title: `${n}`, members: [member], opener }),
        kept: async () => (await store.discussions(channel.id)).map(({ discussion }) => discussion.title).toSorted(),
      };
    },
    both,
  },
  "the usage ledger": {
    open: (file) => {
      const ledger = createUsageLedger({ file, now: () => NOW });
      return {
        read: () => ledger.entries(),
        save: (n) => ledger.add([usage(n)]).then(() => ledger.save()),
        kept: async () => (await ledger.entries()).map((entry) => entry.key).toSorted(),
      };
    },
    both,
  },
  "rooms in a file": {
    open: (file) => {
      const rooms = createRooms({ file });
      return {
        read: () => rooms.list(),
        save: (n) => rooms.create({ name: `${n}`, members: [member] }),
        kept: async () => (await rooms.list()).map((room) => room.name).toSorted(),
      };
    },
    both,
  },
  // Only a whole sign-in writes a record, so here the two saves each remove one of three.
  "sign-ins by OAuth": {
    seed: Object.fromEntries(
      ["1", "2", "3"].map((server) => [
        `local\n${server}`,
        { server, environmentId: null, refreshToken: "r", expiresAt: NOW, signedInAt: NOW },
      ]),
    ),
    open: (file) => {
      const signin = createOAuthSignIn({ file, now: () => NOW } as OAuthSignInDeps);
      return {
        read: () => signin.signedIn(),
        save: (n) => signin.forget(`${n}`),
        kept: async () => (await signin.signedIn()).map((one) => one.server),
      };
    },
    both: ["3"],
  },
  "usage stats": {
    seed: { installId: "11111111-1111-4111-8111-111111111111", enabled: null },
    open: (file) => {
      const telemetry = createTelemetry({ file, collect: async () => assert.fail("nothing is sent"), env: {} });
      return {
        read: () => telemetry.status(),
        save: (n) => (n === 1 ? telemetry.setEnabled(true) : telemetry.resetId()),
        kept: async () => {
          const { choice, installId } = await telemetry.status();
          return [choice, installId !== "11111111-1111-4111-8111-111111111111"];
        },
      };
    },
    both: [true, true],
  },
  "the health log": {
    seed: { checkpoints: [{ at: AT, db: "kinbot", by: "schedule", ok: true, before: 0, after: 0 }] },
    open: (file) => {
      const home = path.dirname(file);
      const watch = createDataWatch({
        t3Dir: null,
        kinbotDb: path.join(home, "kinbot.db"),
        home,
        logFile: file,
        statfs: async () => ({ free: 1, total: 1 }),
        run: async () => ({ busy: false }),
      });
      return {
        read: () => watch.load(),
        save: () => watch.checkpoint("person"),
        kept: async () => (await watch.load(), watch.checkpoints().map((entry) => entry.by)),
      };
    },
    both: ["schedule", "person", "person"],
  },
};

for (const [name, { seed, open, both: expected }] of Object.entries(STORES))
  test(`${name}: a save made during a slow first read is kept, in memory and on disk`, async (t) => {
    const file = path.join(await folder(t), "store.json");
    if (seed) await fs.writeFile(file, JSON.stringify(seed));
    const store = await open(file);
    await race(t, file, store.read, () => store.save(1));
    await store.save(2);
    assert.deepEqual(await store.kept(), expected, "in memory");
    assert.deepEqual(await (await open(file)).kept(), expected, "on disk");
  });

test("two first reads of the push store make one key pair, the one on disk", async (t) => {
  const file = path.join(await folder(t), "push.json");
  let made = 0;
  const store = createPushStore({ file, generateKeys: () => ({ publicKey: `key-${++made}`, privateKey: "p" }) });
  const given: string[] = [];
  const ask = () => store.publicKey().then((key) => given.push(key));
  await race(t, file, ask, ask);
  const saved = JSON.parse(await fs.readFile(file, "utf8")).vapid.publicKey;
  assert.deepEqual([...given, saved], ["key-1", "key-1", "key-1"]);
});

test("a slow first read of the saved dollar quote doesn't undo one just read from the internet, nor ask for it twice", async (t) => {
  const file = path.join(await folder(t), "rate.json");
  await fs.writeFile(file, JSON.stringify({ usdBrl: 4, at: "2026-12-01T00:00:00.000Z" }));
  let fetched = 0;
  const rate = createRateSource({
    file,
    needed: async () => true,
    fetcher: (async () => (
      fetched++,
      Response.json({ result: "success", rates: { BRL: 6 } })
    )) as unknown as typeof fetch,
    now: () => NOW,
  });
  const ask = () => rate.get().then(() => rate.settled());
  await race(t, file, ask, ask);
  await rate.settled();
  assert.deepEqual([(await rate.get()).usdBrl, fetched], [6, 1]);
});

test("a Telegram bot connected while the old token is being opened is the one in use", async (t) => {
  const dir = await folder(t);
  const files = { file: path.join(dir, "telegram.json"), keyFile: path.join(dir, "key") };
  await createTelegramConfig(files).connect(token("A"), bot("1"));
  const config = createTelegramConfig(files);
  await race(t, files.keyFile, config.view, () => config.connect(token("B"), bot("2")));
  assert.equal(await config.token(), token("B"));
});

test("a new WhatsApp link started while the old session is being opened never gets that session back", async (t) => {
  const dir = await folder(t);
  const files = { file: path.join(dir, "whatsapp.json"), keyFile: path.join(dir, "key") };
  const before = createWhatsAppConfig(files);
  await before.load();
  await before.startLinking();
  before.vault.saveSession(() => "the old session");
  await before.flush();
  const config = createWhatsAppConfig(files);
  await race(t, files.keyFile, config.view, () => config.startLinking());
  assert.equal(config.vault.session(), null);
});

test("a first read that fails is tried again by the next caller", async () => {
  let state: string | null = null;
  let tries = 0;
  const load = firstRead(
    () => state,
    async () => {
      if (++tries === 1) throw new Error("the disk is away");
      return (state = "read");
    },
  );
  const [a, b] = await Promise.allSettled([load(), load()]);
  assert.deepEqual([a.status, b.status, tries], ["rejected", "rejected", 1]);
  assert.deepEqual([await load(), await load(), tries], ["read", "read", 2]);
});

// (#406) A read that fails for a moment isn't an empty file.
for (const name of ["push subscriptions", "remote access", "sign-ins by OAuth", "private memory", "usage stats"])
  test(`${name}: a first read that fails for a moment refuses the save, and what was there is kept`, async (t) => {
    const file = path.join(await folder(t), "store.json");
    const { seed, open, both: expected } = STORES[name]!;
    if (seed) await fs.writeFile(file, JSON.stringify(seed));
    await (await open(file)).save(1);
    const before = await fs.readFile(file, "utf8");
    const store = await open(file);
    const real = fs.readFile;
    t.after(() => void (fs.readFile = real));
    fs.readFile = (async (...args: Parameters<typeof real>) => {
      if (args[0] === file) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      return real.apply(fs, args);
    }) as typeof real;
    await assert.rejects(store.save(2), /too many open files/);
    await assert.rejects(store.read(), /too many open files/);
    fs.readFile = real;
    assert.equal(await fs.readFile(file, "utf8"), before);
    await store.save(2);
    assert.deepEqual(await store.kept(), expected);
    assert.deepEqual(await (await open(file)).kept(), expected);
  });

const asideOf = async (file: string) =>
  (await fs.readdir(path.dirname(file))).filter((name) => name.startsWith(`${path.basename(file)}.broken-`));

for (const name of ["push subscriptions", "sign-ins by OAuth", "private memory", "usage stats"])
  test(`${name}: a damaged file is kept beside its place, never saved over`, async (t) => {
    for (const text of ['{"version":', "", "null", "[1]"]) {
      const file = path.join(await folder(t), "store.json");
      await fs.writeFile(file, text);
      const store = await STORES[name]!.open(file);
      await store.save(1);
      const [kept, ...more] = await asideOf(file);
      assert.deepEqual(more, []);
      assert.equal(await fs.readFile(path.join(path.dirname(file), kept!), "utf8"), text);
    }
  });

test("a damaged access.json is a locked one: reading leaves it there, repairing keeps a copy, and there is never no file", async (t) => {
  for (const text of ['{"password":', "", "null", "[]", '"open"']) {
    const file = path.join(await folder(t), "access.json");
    await fs.writeFile(file, text, { mode: 0o644 });
    const reads = createAccessStore(file);
    assert.ok((await reads.read()).password, text);
    assert.equal(reads.damaged(), true);
    assert.deepEqual([await fs.readFile(file, "utf8"), await asideOf(file)], [text, []], "only read");
    const store = createAccessStore(file);
    assert.equal(await store.repair(), true);
    const [kept] = await asideOf(file);
    assert.equal(await fs.readFile(path.join(path.dirname(file), kept!), "utf8"), text);
    if (process.platform !== "win32")
      assert.equal((await fs.stat(path.join(path.dirname(file), kept!))).mode & 0o777, 0o600);
    const next = createAccessStore(file);
    assert.ok((await next.read()).password, "locked at the next start too");
    assert.equal(await next.repair(), false);
    assert.equal((await asideOf(file)).length, 1);
  }
  const none = createAccessStore(path.join(await folder(t), "access.json"));
  assert.deepEqual([await none.repair(), await none.read()], [false, {}], "no file is nothing");
});

test("a damaged access.json mended before the gateway tries again is kept, with the password somebody set", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, "access.json");
  await fs.writeFile(file, "{ half");
  let full = true;
  const store = createAccessStore(file, {
    beforeWrite: () => {
      if (full) throw new Error("the disk is full");
    },
  });
  await assert.rejects(store.repair(), /disk is full/);
  // `kinbot password`, in a process of its own.
  const password = await hashPassword("a new password");
  await fs.writeFile(file, JSON.stringify({ password }));
  full = false;
  assert.equal(await store.repair(), false);
  assert.deepEqual((await store.read()).password, password);
  assert.deepEqual(await fs.readdir(dir), ["access.json"]);
});

test("a password set as the damaged file is being repaired is the one that stays", async (t) => {
  const file = path.join(await folder(t), "access.json");
  await fs.writeFile(file, "{ half");
  const store = createAccessStore(file);
  const password = await hashPassword("a new password");
  await Promise.all([store.repair(), store.update({ password }), store.update({ tunnel: { enabled: true } })]);
  const saved = await createAccessStore(file).read();
  assert.deepEqual([saved.password, saved.tunnel], [password, { enabled: true }]);
});

test("a password with no whole salt and hash, or a broken link in the file's place, is a locked one", async (t) => {
  for (const put of [
    (file: string) =>
      fs.writeFile(file, JSON.stringify({ password: { salt: "", hash: "x" }, tunnel: { enabled: true } })),
    (file: string) => fs.writeFile(file, JSON.stringify({ password: "plain" })),
    ...(process.platform === "win32" ? [] : [(file: string) => fs.symlink(`${file}.gone`, file)]),
  ]) {
    const dir = await folder(t);
    const file = path.join(dir, "access.json");
    await put(file);
    const store = createAccessStore(file);
    const locked = (await store.read()).password;
    assert.ok(locked?.salt && locked.hash);
    assert.equal(await store.repair(), true);
    assert.ok((await fs.lstat(file)).isFile());
    assert.ok((await createAccessStore(file).read()).password?.hash);
  }
});

/** Said in words the catalog has, with no path in them: that is for who runs Kinbot. */
const isIn = (file: string, words: RegExp) => (error: Error & { file?: string }) => {
  assert.match(error.message, words);
  assert.ok(!error.message.includes(path.dirname(file)));
  assert.equal(error.file, file);
  assert.ok(Object.values(EN_SERVER_ERRORS).includes(error.message as never));
  return true;
};
test("a folder or a link loop in a file's place says, in words, to take it away", async (t) => {
  const dir = await folder(t);
  await fs.mkdir(path.join(dir, "folder.json"));
  await assert.rejects(
    readObject(path.join(dir, "folder.json")),
    isIn(path.join(dir, "folder.json"), /^A folder is where/),
  );
  if (process.platform === "win32") return;
  await fs.symlink("loop.json", path.join(dir, "loop.json"));
  await assert.rejects(
    readObject(path.join(dir, "loop.json")),
    isIn(path.join(dir, "loop.json"), /^A link that leads back to itself is where/),
  );
});

test("a private memory's copy goes after its days, and only it", async (t) => {
  const file = path.join(await folder(t), "private-chat-memory.json");
  for (const name of [`${file}.broken-1000`, `${file}.broken-5000`, file]) await fs.writeFile(name, "x");
  await dropSetAside(file, 5_000, 6_000);
  assert.deepEqual((await fs.readdir(path.dirname(file))).toSorted(), [
    "private-chat-memory.json",
    "private-chat-memory.json.broken-5000",
  ]);
});

test("a job that fails at the start is tried again until it goes through, and then no more", async () => {
  let tries = 0;
  const failed: string[] = [];
  let done!: () => void;
  const through = new Promise<void>((resolve) => (done = resolve));
  const job = async () => {
    if (++tries < 3) throw new Error(`try ${tries}`);
    done();
  };
  const alive = setInterval(() => {}, 5); // its own timer never keeps a process alive
  await keepTrying(job, (error) => failed.push(error.message), 5);
  assert.deepEqual([tries, failed], [1, ["try 1"]], "the start goes on after the first");
  await through;
  await new Promise((resolve) => setTimeout(resolve, 30));
  clearInterval(alive);
  assert.deepEqual([tries, failed], [3, ["try 1", "try 2"]]);
});

test("the gateway tries remote access, the held notices and the app password again, and drops the old private copies", async () => {
  const gateway = await fs.readFile(new URL("./gateway.mts", import.meta.url), "utf8");
  assert.match(gateway, /keepTrying\(remoteAccess\.boot,/);
  assert.match(gateway, /keepTrying\(pushStore\.start,/);
  assert.match(gateway, /await keepTrying\(\s*async \(\) => \{\s*if \(await accessStore\.repair\(\)\)/);
  assert.match(gateway, /dropSetAside\(privateMemoryFile, PRIVATE_MEMORY_KEEP_MS\)/);
  assert.match(gateway, /setAside: setAsideFiles\(\[keysDir, appDir\]\)/);
});

test("who runs Kinbot is told which file is in the way, and no page is", async () => {
  const dir = testDir("first-read-said-");
  const file = path.join(dir, "access.json");
  await fs.mkdir(file);
  const error = await readObject(file).then(
    () => null,
    (failed: Error) => failed,
  );
  assert.ok(!error!.message.includes(dir));
  assert.ok(saidToOwner(error).endsWith(`(${file})`));
  assert.equal(saidToOwner(new Error("The disk is full")), "The disk is full");
  assert.equal(saidToOwner("plain"), "plain");
});
