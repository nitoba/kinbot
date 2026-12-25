import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import path from "node:path";
import { createNodeSync, isAllowedSyncPath } from "./node-sync.mts";
import { MANAGED_END, MANAGED_START } from "./bot-template.mts";
import { writeOver } from "./safe-write.mts";
import { createWriteOver } from "./written-over.mts";

async function makeNode(prefix: string) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const appDir = path.join(root, ".botapp");
  await mkdir(appDir, { recursive: true });
  const vaultFile = path.join(root, "vault.enc");
  const vaultKeyFile = path.join(root, ".vault-key");
  const sessionSecretFile = path.join(appDir, "session-secret");
  return { root, appDir, vaultFile, vaultKeyFile, sessionSecretFile };
}

test("isAllowedSyncPath allows portable Bot/state files and blocks secrets and traversal", () => {
  assert.equal(isAllowedSyncPath("vault.enc"), true);
  assert.equal(isAllowedSyncPath(".botapp/settings.json"), true);
  assert.equal(isAllowedSyncPath("scout/.bot/bot.json"), true);
  assert.equal(isAllowedSyncPath("scout/.bot/last-context.md"), true);
  assert.equal(isAllowedSyncPath("scout/memory/MEMORY.md"), true);
  assert.equal(isAllowedSyncPath("scout/library/notes.md"), true);
  assert.equal(isAllowedSyncPath(".vault-key"), false);
  assert.equal(isAllowedSyncPath(".botapp/session-secret"), false);
  assert.equal(isAllowedSyncPath(".botapp/machines/environments.json"), false);
  assert.equal(isAllowedSyncPath("../etc/passwd"), false);
  assert.equal(isAllowedSyncPath("scout/.git/HEAD"), false);
});

test("joinPeer bootstraps vault key and bidirectional sync resolves bot.json conflicts by placementEpoch", async () => {
  const nas = await makeNode("node-nas-");
  const m5 = await makeNode("node-m5-");
  try {
    // Seed NAS with vault key, encrypted vault, session secret, and a Bot at epoch 1.
    await writeFile(nas.vaultKeyFile, Buffer.from("0123456789abcdef0123456789abcdef"));
    await writeFile(nas.vaultFile, JSON.stringify({ format: "bot-vault", version: 1, data: "cipher" }));
    await writeFile(nas.sessionSecretFile, "shared-session-secret");
    await mkdir(path.join(nas.root, "ops", ".bot"), { recursive: true });
    await mkdir(path.join(nas.root, "ops", "memory"), { recursive: true });
    await writeFile(
      path.join(nas.root, "ops", ".bot", "bot.json"),
      JSON.stringify({ name: "Ops", activeEnvironmentId: "env-nas", placementEpoch: 1 }),
    );
    await writeFile(path.join(nas.root, "ops", "memory", "MEMORY.md"), "# NAS memory\n");

    const nasSync = createNodeSync({
      botsRoot: nas.root,
      appDir: nas.appDir,
      vaultFile: nas.vaultFile,
      vaultKeyFile: nas.vaultKeyFile,
      sessionSecretFile: nas.sessionSecretFile,
    });

    // In-memory HTTP bridge from M5 -> NAS.
    const fetcher = async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      const auth = (init.headers as Record<string, string> | undefined)?.authorization;
      if (u.pathname === "/api/cluster/redeem" && init.method === "POST") {
        try {
          return Response.json(await nasSync.redeemJoinCode(JSON.parse(String(init.body))));
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: e.status ?? 400 });
        }
      }
      if (!(await nasSync.verifyBearer(auth))) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (u.pathname === "/api/cluster/manifest") return Response.json({ files: await nasSync.manifest() });
      if (u.pathname === "/api/cluster/file" && (!init.method || init.method === "GET")) {
        const file = await nasSync.readSyncFile(u.searchParams.get("path") ?? "");
        return file ? new Response(new Uint8Array(file.bytes)) : new Response("not found", { status: 404 });
      }
      if (u.pathname === "/api/cluster/file" && init.method === "PUT") {
        const body = JSON.parse(String(init.body));
        const applied = await nasSync.applyIncomingFile(
          body.path,
          Buffer.from(body.contentBase64, "base64"),
          body.mtimeMs,
          body.epoch,
        );
        return Response.json({ applied });
      }
      return new Response("not found", { status: 404 });
    };

    const m5Sync = createNodeSync({
      botsRoot: m5.root,
      appDir: m5.appDir,
      vaultFile: m5.vaultFile,
      vaultKeyFile: m5.vaultKeyFile,
      sessionSecretFile: m5.sessionSecretFile,
      fetcher,
    });

    const { code } = await nasSync.createJoinCode();
    await m5Sync.joinPeer({
      peerUrl: "https://nas.ts.net",
      code,
      self: { id: "env-m5", label: "Air M5", url: "https://m5.ts.net" },
    });

    // M5 received the vault key, vault ciphertext, session secret, and Ops bot!
    assert.equal((await readFile(m5.vaultKeyFile)).toString(), "0123456789abcdef0123456789abcdef");
    assert.equal(await readFile(m5.sessionSecretFile, "utf8"), "shared-session-secret");
    assert.match(await readFile(path.join(m5.root, "ops", "memory", "MEMORY.md"), "utf8"), /NAS memory/);

    // Simulate failover on M5 while NAS was offline: M5 bumps placementEpoch to 2.
    await writeFile(
      path.join(m5.root, "ops", ".bot", "bot.json"),
      JSON.stringify({ name: "Ops", activeEnvironmentId: "env-m5", placementEpoch: 2 }),
    );
    // Even if NAS's file has a newer mtime at epoch 1, M5's epoch 2 wins on sync!
    await writeFile(
      path.join(nas.root, "ops", ".bot", "bot.json"),
      JSON.stringify({ name: "Ops", activeEnvironmentId: "env-nas", placementEpoch: 1 }),
    );

    const res = await m5Sync.syncAll();
    assert.equal(res[0].pushed >= 1, true);
    const nasBotAfter = JSON.parse(await readFile(path.join(nas.root, "ops", ".bot", "bot.json"), "utf8"));
    assert.equal(nasBotAfter.activeEnvironmentId, "env-m5");
    assert.equal(nasBotAfter.placementEpoch, 2);
  } finally {
    await rm(nas.root, { recursive: true });
    await rm(m5.root, { recursive: true });
  }
});

test("a bot comes to another machine after its memory, and not without it", async () => {
  const from = await makeNode("node-from-");
  const to = await makeNode("node-to-");
  try {
    const file = (node: typeof from, ...rel: string[]) => path.join(node.root, "ops", ...rel);
    for (const dir of [".bot", "memory"]) await mkdir(file(from, dir), { recursive: true });
    await writeFile(file(from, ".bot", "bot.json"), JSON.stringify({ name: "Ops" }));
    await writeFile(file(from, "AGENTS.md"), "# Ops\n");
    await writeFile(file(from, "memory", "MEMORY.md"), "- Closes at 6\n");
    /** The bot's files the other machine had when the bot itself came. */
    const had: string[][] = [];
    const nodes: Map<typeof from, ReturnType<typeof createNodeSync>> = new Map(
      [from, to].map((node) => [
        node,
        createNodeSync({
          botsRoot: node.root,
          ...node,
          applyFile: async (rel, write) => {
            if (rel.endsWith("bot.json"))
              had.push([file(node, "AGENTS.md"), file(node, "memory", "MEMORY.md")].filter((one) => existsSync(one)));
            return write();
          },
          fetcher: async (url, init = {}) => {
            const other = nodes.get(node === from ? to : from)!;
            const at = new URL(url);
            if (at.pathname.endsWith("/manifest")) return Response.json({ files: await other.manifest() });
            const rel = at.searchParams.get("path") ?? JSON.parse(String(init.body)).path;
            if (lost && rel.endsWith("MEMORY.md")) return new Response("busy", { status: 503 });
            if (init.method === "PUT") {
              const { contentBase64, mtimeMs } = JSON.parse(String(init.body));
              return Response.json({
                applied: await other.applyIncomingFile(rel, Buffer.from(contentBase64, "base64"), mtimeMs),
              });
            }
            return new Response(new Uint8Array((await other.readSyncFile(rel))!.bytes));
          },
        }),
      ]),
    );
    let lost = true;
    const peer = { id: "x", label: "x", url: "https://x.test", lastSyncedAt: null, lastError: null };
    for (const by of [to, from]) {
      had.length = 0;
      lost = true;
      await nodes.get(by)!.syncWithPeer(peer);
      assert.equal(
        existsSync(file(to, ".bot", "bot.json")),
        false,
        "its memory didn't come: it waits for the next sync",
      );
      lost = false;
      await nodes.get(by)!.syncWithPeer(peer);
      assert.deepEqual(had, [[file(to, "AGENTS.md"), file(to, "memory", "MEMORY.md")]]);
      assert.ok(existsSync(file(to, ".bot", "bot.json")));
      await rm(path.join(to.root, "ops"), { recursive: true });
    }
  } finally {
    await rm(from.root, { recursive: true });
    await rm(to.root, { recursive: true });
  }
});

test("a settings.json from another machine may lower this one's default access, never raise it (#224)", async () => {
  const node = await makeNode("node-access-");
  try {
    const sync = createNodeSync({ botsRoot: node.root, ...node });
    const file = path.join(node.appDir, "settings.json");
    const local = async () => JSON.parse(await readFile(file, "utf8"));
    const receive = (value: unknown, mtimeMs: number) =>
      sync.applyIncomingFile(".botapp/settings.json", Buffer.from(JSON.stringify(value)), mtimeMs);
    const base = Date.now() + 60_000;
    // Nothing saved here yet: the default is Auto-review, and stays. Everything else is taken.
    assert.equal(await receive({ autoReview: false, userName: "Ana" }, base), true);
    assert.deepEqual(await local(), { autoReview: true, userName: "Ana" });
    // At the sender's time, so this machine's copy doesn't win and lower the sender's.
    assert.equal(Math.round((await stat(file)).mtimeMs), base);
    assert.equal(await receive({ autoReview: false, userName: "Bia" }, base + 1000), true);
    assert.deepEqual(await local(), { autoReview: true, userName: "Bia" });
    // A file that can't be read is the default too.
    await writeFile(file, "{");
    assert.equal(await receive({ autoReview: false }, base + 2000), true);
    assert.equal((await local()).autoReview, true);
    // The owner confirmed it on this machine: kept, and lowering it elsewhere still arrives.
    await writeFile(file, JSON.stringify({ autoReview: false }));
    assert.equal(await receive({ autoReview: false, userName: "Caio" }, base + 3000), true);
    assert.deepEqual(await local(), { autoReview: false, userName: "Caio" });
    assert.equal(await receive({ autoReview: true }, base + 4000), true);
    assert.equal((await local()).autoReview, true);
  } finally {
    await rm(node.root, { recursive: true });
  }
});

test("another machine's memory has the sender's date before it takes its place: a line written right after is newer", async () => {
  const node = await makeNode("node-memory-");
  const file = path.join(node.root, "ops", "memory", "MEMORY.md");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "- old\n");
  const base = Math.floor(Date.now() / 1000) * 1000 - 60_000;
  await utimes(file, new Date(base), new Date(base));
  const real = fsp.utimes;
  let after = false;
  fsp.utimes = async (at, ...times) => {
    after ||= at === file;
    await real(at, ...times);
  };
  syncBuiltinESMExports();
  try {
    const sync = createNodeSync({ botsRoot: node.root, ...node });
    assert.equal(await sync.applyIncomingFile("ops/memory/MEMORY.md", Buffer.from("- theirs\n"), base + 1000), true);
    assert.equal(await readFile(file, "utf8"), "- theirs\n");
    assert.equal(Math.round((await stat(file)).mtimeMs), base + 1000);
    assert.equal(after, false, "the file in its place is never dated");
  } finally {
    fsp.utimes = real;
    syncBuiltinESMExports();
    await rm(node.root, { recursive: true });
  }
});

test("a memory that isn't text all through goes over byte for byte", async () => {
  const node = await makeNode("node-bytes-");
  try {
    const sync = createNodeSync({ botsRoot: node.root, ...node });
    const file = path.join(node.root, "ops", "memory", "MEMORY.md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "- old\n");
    const latin = Buffer.from("- caf\u00e9\n", "latin1");
    const later = Date.now() + 60_000;
    assert.equal(await sync.applyIncomingFile("ops/memory/MEMORY.md", latin, later), true);
    assert.deepEqual(await readFile(file), latin);
    assert.equal(await sync.applyIncomingFile("ops/memory/MEMORY.md", Buffer.from("- text\n"), later + 1000), true);
    assert.equal(await readFile(file, "utf8"), "- text\n");
  } finally {
    await rm(node.root, { recursive: true });
  }
});

test("an AGENTS.md from another machine is written over the one the bot's sessions have mounted, at the sender's time", async () => {
  const node = await makeNode("node-agents-");
  try {
    const file = path.join(node.root, "alpha", "AGENTS.md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "mine, and longer\n");
    writeOver(createWriteOver({ which: (one) => one === file, keep: path.join(node.root, "saves") }));
    const sync = createNodeSync({ botsRoot: node.root, ...node });
    const { ino } = await stat(file);
    const at = Date.now() + 60_000;
    assert.equal(await sync.applyIncomingFile("alpha/AGENTS.md", Buffer.from("theirs\n"), at), true);
    assert.equal(await readFile(file, "utf8"), "theirs\n");
    const now = await stat(file);
    assert.equal(now.ino, ino);
    assert.equal(Math.round(now.mtimeMs), at);
  } finally {
    writeOver(null);
    await rm(node.root, { recursive: true });
  }
});

const said = (text: string, memory: string) =>
  `${MANAGED_START}\n${text}\n${memory && `\n<memory>\n${memory}\n</memory>\n`}\n## Visuals\n${MANAGED_END}\n\nBe kind.\n`;
test("what a bot remembers on one computer isn't in its instructions on the other, and the two don't go on exchanging them", async () => {
  for (const older of [false, true]) {
    const [a, b] = [await makeNode("node-says-"), await makeNode("node-hears-")];
    try {
      const remembers: Record<string, string> = { a: "- Saved in A", b: "- Saved in B" };
      const nodes: Record<string, ReturnType<typeof createNodeSync>> = {};
      let went = 0;
      const nodeOf = (name: string, node: typeof a, other: string, old = false) =>
        createNodeSync({
          botsRoot: node.root,
          ...node,
          memoryBlock: old ? undefined : async () => `<memory>\n${remembers[name]}\n</memory>`,
          fetcher: async (url: string, init: RequestInit = {}) => {
            const [at, there] = [new URL(url), nodes[other]!];
            const bare = !older && at.searchParams.get("bare") === "1";
            if (at.pathname.endsWith("/manifest"))
              return Response.json({ files: await there.manifest({ bare }), ...(bare ? { bare } : {}) });
            went++;
            if (init.method !== "PUT") {
              const file = await there.readSyncFile(at.searchParams.get("path")!, { bare });
              return new Response(new Uint8Array(file!.bytes));
            }
            const { path: rel, contentBase64, mtimeMs } = JSON.parse(String(init.body));
            const bytes = Buffer.from(contentBase64, "base64");
            if (!older) assert.doesNotMatch(bytes.toString("utf8"), /Saved in/);
            return Response.json({ applied: await there.applyIncomingFile(rel, bytes, mtimeMs) });
          },
        } as Parameters<typeof createNodeSync>[0]);
      nodes.a = nodeOf("a", a, "b");
      nodes.b = nodeOf("b", b, "a");
      const file = (node: typeof a) => path.join(node.root, "ops", "AGENTS.md");
      let clock = Date.now() - 100_000;
      const write = async (node: typeof a, text: string) => {
        await mkdir(path.join(node.root, "ops", ".bot"), { recursive: true });
        await writeFile(path.join(node.root, "ops", ".bot", "bot.json"), "{}");
        await writeFile(file(node), text);
        const at = new Date((clock += 1000));
        await utimes(file(node), at, at);
      };
      const round = async () => {
        await nodes.a!.syncWithPeer(peer("b"));
        await nodes.b!.syncWithPeer(peer("a"));
      };
      const both = async () => [await readFile(file(a), "utf8"), await readFile(file(b), "utf8")];
      await write(b, said("One", ""));
      await write(a, said("Two", remembers.a!));
      await round();
      assert.deepEqual(await both(), [said("Two", remembers.a!), said("Two", remembers.b!)]);
      // Only what one remembers changed.
      remembers.b = "- Saved in B\n- And more";
      await write(b, said("Two", remembers.b));
      await round();
      assert.deepEqual(await both(), [said("Two", remembers.a!), said("Two", remembers.b)]);
      went = 0;
      for (let times = 0; times < 3; times++) await round();
      assert.equal(went, 0, "nothing goes back and forth");
      // The owner's own words still go.
      const mine = "\nLike this:\n<memory>\nand this is mine too.\n";
      await write(b, said("Three", remembers.b) + mine);
      await round();
      assert.deepEqual(await both(), [said("Three", remembers.a!) + mine, said("Three", remembers.b) + mine]);
      // With the block's end taken out by hand on one, and something new from the other.
      await write(a, (said("Three", remembers.a!) + mine).replace("\n</memory>\n", "\n"));
      await round();
      await write(b, said("Four", remembers.b) + mine);
      await round();
      assert.deepEqual(await both(), [said("Four", remembers.a!) + mine, said("Four", remembers.b) + mine]);
    } finally {
      await rm(a.root, { recursive: true });
      await rm(b.root, { recursive: true });
    }
  }
});

const peer = (id: string) => ({ id, label: id, url: `https://${id}.test`, lastSyncedAt: null, lastError: null });
test("a memory in two parts stays on its computer: neither given nor taken, by this Kinbot's peers or an older one's", async () => {
  for (const older of [false, true]) {
    const [a, b] = [await makeNode("node-apart-"), await makeNode("node-whole-")];
    try {
      let split = false;
      const told: string[][] = [];
      const nodeOf = (node: typeof a, fetcher: any, more: object = {}) =>
        createNodeSync({ botsRoot: node.root, ...node, fetcher, ...more });
      type Node = ReturnType<typeof createNodeSync>;
      const nodes: { a?: Node; b?: Node } = {};
      /** What `to` answers over the network. An older Kinbot takes no notice of the part of the manifest it doesn't know. */
      const bridge =
        (to: "a" | "b") =>
        async (url: string, init: RequestInit = {}) => {
          const [at, node] = [new URL(url), nodes[to]!];
          if (at.pathname.endsWith("/manifest"))
            return Response.json({
              files: await node.manifest(),
              ...(older ? {} : { apart: await node.apartHere() }),
            });
          if (init.method !== "PUT") {
            const file = await node.readSyncFile(at.searchParams.get("path")!);
            return file ? new Response(new Uint8Array(file.bytes)) : new Response("", { status: 404 });
          }
          const { path: rel, contentBase64, mtimeMs, epoch } = JSON.parse(String(init.body));
          const bytes = Buffer.from(contentBase64, "base64");
          return Response.json({ applied: await node.applyIncomingFile(rel, bytes, mtimeMs, epoch) });
        };
      nodes.a = nodeOf(a, bridge("b"), { apart: (slug: string) => split && slug === "ops" });
      nodes.b = nodeOf(b, bridge("a"), older ? {} : { onApart: (_peer: unknown, slugs: string[]) => told.push(slugs) });
      const round = async () => [await nodes.a!.syncWithPeer(peer("b")), await nodes.b!.syncWithPeer(peer("a"))];
      let clock = Date.now() - 100_000;
      const write = async (node: typeof a, rel: string, text: string) => {
        const file = path.join(node.root, rel);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text);
        const at = new Date((clock += 1000));
        await utimes(file, at, at);
      };
      const read = (node: typeof a, rel: string) => readFile(path.join(node.root, rel), "utf8").catch(() => null);
      await write(a, "ops/.bot/bot.json", JSON.stringify({ name: "Ops" }));
      const whole = { "ops/AGENTS.md": "all", "ops/memory/MEMORY.md": "- all\n", "ops/memory/notes/x.md": "- note\n" };
      for (const [rel, text] of Object.entries(whole)) await write(a, rel, text);
      await write(a, "ops/library/r.md", "report");
      await round();
      assert.equal(await read(b, "ops/memory/MEMORY.md"), "- all\n", "whole, it goes as before");

      split = true;
      const common = { "ops/AGENTS.md": "common", "ops/memory/MEMORY.md": "- common\n" };
      for (const [rel, text] of Object.entries(common)) await write(a, rel, text);
      await rm(path.join(a.root, "ops/memory/notes/x.md"));
      await round();
      // The other one goes on: newer than what is here, and still not taken.
      await write(b, "ops/memory/MEMORY.md", "- all\n- and more there\n");
      await write(b, "ops/AGENTS.md", "all, and more there");
      await write(b, "ops/library/r.md", "report, again");
      for (let times = 0; times < 3; times++) await round();
      for (const [rel, text] of Object.entries(common)) assert.equal(await read(a, rel), text, rel);
      assert.equal(await read(a, "ops/memory/notes/x.md"), null);
      assert.equal(await read(b, "ops/memory/MEMORY.md"), "- all\n- and more there\n");
      assert.equal(await read(b, "ops/memory/notes/x.md"), "- note\n");
      assert.equal(await read(a, "ops/library/r.md"), "report, again", "everything else of the bot's still goes");
      if (!older) {
        assert.deepEqual(told.at(-1), ["ops"]);
        assert.deepEqual(
          await round(),
          [
            { pulled: 0, pushed: 0 },
            { pulled: 0, pushed: 0 },
          ],
          "and nothing is sent for nothing",
        );
      }
      assert.deepEqual(
        (await nodes.a.manifest()).map((one) => one.path),
        ["ops/.bot/bot.json", "ops/library/r.md"],
        "nor listed",
      );
      assert.equal(
        await nodes.a.readSyncFile("ops/memory/MEMORY.md"),
        null,
        "asked for by name, as one that isn't there",
      );
    } finally {
      await rm(a.root, { recursive: true });
      await rm(b.root, { recursive: true });
    }
  }
});

test("a computer linked after the split is given the bot's instructions once, as everybody may read them", async () => {
  for (const older of [false, true])
    for (const asks of ["a", "c"] as const) {
      if (older && asks === "c") continue; // an older one takes only what the manifest lists, so this one hands it over
      const [a, c] = [await makeNode("node-kept-"), await makeNode("node-late-")];
      try {
        const nodes: Record<string, ReturnType<typeof createNodeSync>> = {};
        const bridge =
          (to: string) =>
          async (url: string, init: RequestInit = {}) => {
            const [at, node] = [new URL(url), nodes[to]!];
            if (at.pathname.endsWith("/manifest"))
              return Response.json({
                files: await node.manifest(),
                ...(older ? {} : { apart: await node.apartHere(), offers: await node.offers() }),
              });
            if (init.method !== "PUT") {
              const file = await node.readSyncFile(at.searchParams.get("path")!);
              return file ? new Response(new Uint8Array(file.bytes)) : new Response("", { status: 404 });
            }
            const { path: rel, contentBase64, mtimeMs, epoch, first } = JSON.parse(String(init.body));
            const bytes = Buffer.from(contentBase64, "base64");
            const how = older ? {} : { first };
            return Response.json({ applied: await node.applyIncomingFile(rel, bytes, mtimeMs, epoch, how) });
          };
        let ready = false;
        nodes.a = createNodeSync({
          botsRoot: a.root,
          ...a,
          fetcher: bridge("c") as never,
          apart: (slug) => slug === "ops",
          offer: async (_slug, text) => (ready ? text.replace("PRIVATE", "common") : null),
        });
        nodes.c = createNodeSync({ botsRoot: c.root, ...c, fetcher: bridge("a") as never });
        const sync = () => nodes[asks]!.syncWithPeer(peer(asks === "a" ? "c" : "a"));
        await mkdir(path.join(a.root, "ops", ".bot"), { recursive: true });
        await writeFile(path.join(a.root, "ops", "AGENTS.md"), "Be kind. PRIVATE\n");
        await sync();
        assert.equal(
          await stat(path.join(c.root, "ops")).catch(() => null),
          null,
          "with no bot there is nothing to give",
        );
        await mkdir(path.join(a.root, "ops", "memory"), { recursive: true });
        await writeFile(path.join(a.root, "ops", "memory", "MEMORY.md"), "- common\n");
        await writeFile(path.join(a.root, "ops", ".bot", "bot.json"), JSON.stringify({ name: "Ops" }));
        ready = true;
        await sync();
        const file = path.join(c.root, "ops", "AGENTS.md");
        assert.equal(await readFile(file, "utf8"), "Be kind. common\n");
        assert.match(await readFile(path.join(c.root, "ops", ".bot", "bot.json"), "utf8"), /Ops/);
        await assert.rejects(readFile(path.join(c.root, "ops", "memory", "MEMORY.md")), "the memory still stays");
        // Its own from then on.
        await writeFile(file, "Mine now\n");
        const past = new Date(Date.now() - 1_000_000);
        await utimes(file, past, past);
        await sync();
        assert.equal(await readFile(file, "utf8"), "Mine now\n");
        assert.equal(await readFile(path.join(a.root, "ops", "AGENTS.md"), "utf8"), "Be kind. PRIVATE\n");
      } finally {
        await rm(a.root, { recursive: true });
        await rm(c.root, { recursive: true });
      }
    }
});
