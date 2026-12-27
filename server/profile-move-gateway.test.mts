// "Move to an organization" for a profile (beta), through the real gateways: the default profile's, one profile's own (a second
// process with its own T3 Code, here the fake one), and the routes. The engine and its cut-and-resume cases are in
// profile-move.test.mts; this is the wiring: the owner's routes and who may call them, the profile's gateway stopped and
// started again, the bots made in this gateway's T3, the registry's rows, the Vault and the routines read from the profile's T3.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { appKeysDir } from "./app-keys.mts";
import { createVault } from "./vault.mts";
import { later } from "./test-cleanup.mts";
import { notOnWindows } from "./test-platform.mts";

const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));

async function reservePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function http(url: string, method = "GET", body?: object, headers: Record<string, string> = {}) {
  const target = new URL(url);
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port: target.port,
        path: target.pathname + target.search,
        method,
        agent: false,
        headers: { host: target.host, ...(body ? { "content-type": "application/json" } : {}), ...headers },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (data += chunk));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode!, body: data ? JSON.parse(data) : null });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`Gateway request timed out: ${method} ${url}`)));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function waitFor(check: () => Promise<boolean>, message: string, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await delay(150);
  }
  throw new Error(message);
}

test(
  "a profile is moved into a new organization through the gateways, and taken back",
  { timeout: 180_000, ...notOnWindows("a bot's folder isn't copied on Windows (COPY_UNSAFE)") },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "kinbot-profile-move-"));
    later(t, () => rm(root, { recursive: true, force: true }));
    const t3Personal = await startFakeT3(root, 0, { environmentId: "test-personal", tokens: ["fixture-personal"] });
    const t3Work = await startFakeT3(root, 0, { environmentId: "test-work", scenario: "routines" });
    later(t, () => Promise.all([t3Personal.close(), t3Work.close()]));
    const reserved = await Promise.all([reservePort(), reservePort(), reservePort()]);
    await Promise.all(reserved.map((port) => port.close()));
    const [personal, , work] = reserved.toSorted((a, b) => a.port - b.port);
    const personalUrl = `http://127.0.0.1:${personal.port}`;
    const workUrl = `http://work.kinbot.localhost:${work.port}`;
    const tokenPath = path.join(root, "input-token");
    await writeFile(tokenPath, "fixture-only\n");
    const env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      HOME: root,
      USERPROFILE: root,
      KINBOT_HOME: root,
      PORT: String(personal.port),
      T3_URL: `http://127.0.0.1:${t3Personal.port}`,
      T3_TOKEN: "fixture-personal",
      KINBOT_TELEMETRY_URL: "http://127.0.0.1:9/v1/ping",
      KINBOT_ACCOUNT_SETUP: "off",
    };
    let gateway: ChildProcess | undefined;
    let logs = "";
    later(t, async () => {
      if (gateway && gateway.exitCode === null) {
        const closed = once(gateway, "close");
        gateway.kill();
        await closed;
      }
    });
    const command = async (...args: string[]) => {
      const child = spawn(process.execPath, [cli, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      child.stdout.on("data", (chunk) => (output += String(chunk)));
      child.stderr.on("data", (chunk) => (output += String(chunk)));
      const [code] = await once(child, "close");
      return { code, output };
    };
    const startGateway = async () => {
      gateway = spawn(process.execPath, [cli, "serve"], { env, stdio: ["ignore", "pipe", "pipe"] });
      gateway.stdout?.on("data", (chunk) => (logs += String(chunk)));
      gateway.stderr?.on("data", (chunk) => (logs += String(chunk)));
      await waitFor(
        async () => (await http(personalUrl + "/api/health")).status === 200,
        `Personal didn't start\n${logs}`,
      );
    };
    const same = { origin: personalUrl };
    const moves = (suffix = "") => `${personalUrl}/api/profile-moves/work${suffix}`;
    const settled = async () => {
      await waitFor(
        async () => (await http(moves(), "GET")).body.move?.state !== "running",
        `the move didn't stop\n${logs}`,
      );
      return (await http(moves())).body.move;
    };

    // ----- what the profile holds, on disk, before its own gateway has ever started -----
    const profileDir = path.join(root, "profiles", "work");
    const profileBots = path.join(profileDir, "bots");
    await mkdir(path.join(profileBots, ".botapp"), { recursive: true });
    for (const [slug, name] of [
      ["alpha", "Atlas"],
      ["dev", "Dev"],
    ]) {
      const dir = path.join(profileBots, slug);
      await mkdir(path.join(dir, ".bot"), { recursive: true });
      await mkdir(path.join(dir, "memory"), { recursive: true });
      await writeFile(
        path.join(dir, ".bot", "bot.json"),
        JSON.stringify({ name, color: "green", createdAt: "2026-01-01T00:00:00Z" }),
      );
      await writeFile(path.join(dir, "memory", "MEMORY.md"), `# ${name} memory\n\nAcme's door code is 4711.\n`);
    }
    await writeFile(
      path.join(profileBots, ".botapp", "person-marks.json"),
      JSON.stringify({ version: 1, words: { "bot:alpha:name": [{ text: "Atlas", by: "Ana" }] }, levels: {} }),
    );
    await writeFile(
      path.join(profileBots, ".botapp", "shared-memory.md"),
      "# Shared facts (all Bots)\n\nAcme closes at 18h.\n",
    );
    const profileVault = createVault({
      file: path.join(profileDir, "vault.enc"),
      keyFile: path.join(profileDir, ".vault-key"),
    });
    const login = await profileVault.create({
      type: "login",
      title: "Bank",
      website: "bank.example",
      username: "ana",
      password: "acme-password",
    });
    const profileKeys = appKeysDir(root, profileDir);
    await mkdir(profileKeys, { recursive: true });
    await writeFile(
      path.join(profileKeys, "vault-access.json"),
      JSON.stringify({ version: 1, bots: { alpha: [login.id], dev: [] } }),
    );
    await writeFile(
      path.join(profileKeys, "bot-homes.json"),
      JSON.stringify({
        alpha: { projectId: "project-alpha", mainThreadId: "thread-alpha" },
        dev: { projectId: "project-dev", mainThreadId: "thread-dev" },
      }),
    );

    // ----- this install: two bots of its own, the profile registered, beta profiles on -----
    for (const slug of ["home", "garden"]) {
      const dir = path.join(root, "bots", slug);
      await mkdir(path.join(dir, ".bot"), { recursive: true });
      await writeFile(
        path.join(dir, ".bot", "bot.json"),
        JSON.stringify({ name: slug, primary: slug === "home", createdAt: "2026-01-01T00:00:00Z" }),
      );
    }
    const added = await command(
      "profile",
      "add",
      "work",
      "--name",
      "Acme",
      "--port",
      String(work.port),
      "--t3-url",
      `http://127.0.0.1:${t3Work.port}`,
      "--t3-token-file",
      tokenPath,
    );
    assert.equal(added.code, 0, added.output);
    await startGateway();
    assert.equal((await http(personalUrl + "/api/settings", "PUT", { beta: { profiles: true } }, same)).status, 200);
    await waitFor(
      async () => (await http(workUrl + "/api/health")).status === 200,
      `Acme's gateway didn't start\n${logs}`,
    );
    // Its bots are read by its own gateway first, so they are the ones it knows.
    await waitFor(
      async () => (await http(workUrl + "/api/bots")).body?.bots?.length === 2,
      "the profile's bots weren't listed",
    );

    // ----- who may ask -----
    assert.equal(
      (await http(moves(), "GET", undefined, { "x-forwarded-for": "192.0.2.2" })).status,
      403,
      "not through a proxy",
    );
    assert.equal(
      (await http(moves(), "POST", {}, { origin: "https://elsewhere.example" })).status,
      403,
      "not from another site",
    );
    assert.equal(
      (await http(`http://127.0.0.1:${work.port}/api/profile-moves/work`)).status,
      403,
      "not from the profile's own gateway",
    );
    assert.equal((await http(personalUrl + "/api/profile-moves/nobody")).status, 404);

    // ----- the preview: what would move, and nothing changed -----
    const first = await http(moves());
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.move, null);
    const preview = first.body.preview;
    assert.equal(preview.organization, "Acme");
    assert.deepEqual(preview.bots.map((bot: { slug: string }) => bot.slug).toSorted(), ["alpha", "dev"]);
    assert.equal(preview.vault.items, 1);
    assert.equal(preview.sharedMemory, true);
    assert.equal(typeof preview.routines, "number", "its Kinbot's engine answered");
    assert.equal(preview.routines, 4, "the routines of its bots, read from its T3 Code");
    assert.deepEqual(preview.blockers, []);
    assert.equal((await http(personalUrl + "/api/organizations")).body.organizations.length, 1);
    assert.equal((await http(moves() + "?name=Personal")).body.preview.blockers[0], "name-taken");

    // ----- the move -----
    assert.equal((await http(moves(), "POST", { name: "Personal" }, same)).status, 409, "a name taken is refused");
    const begun = await http(moves(), "POST", {}, same);
    assert.equal(begun.status, 202, JSON.stringify(begun.body));
    assert.equal((await http(moves(), "POST", {}, same)).status, 409, "once");
    const done = await settled();
    assert.equal(done.state, "done", `${done.error}\n${logs}`);
    const orgId = done.organization.id;
    assert.equal(done.counts.bots.done, 2);

    // The profile's gateway is stopped, and archived so it can be restored; its folder and T3 are untouched.
    await waitFor(
      async () => (await http(workUrl + "/api/health").catch(() => null)) === null,
      "the profile's gateway is still running",
    );
    const profiles = (await http(personalUrl + "/api/profiles")).body;
    assert.equal(profiles.entries.find((entry: { id: string }) => entry.id === "work").archived, true);
    assert.ok(existsSync(path.join(profileBots, "alpha", "memory", "MEMORY.md")));

    // The organization: the profile's name, its bots, this install's bots stay in the first.
    const list = (await http(personalUrl + "/api/organizations")).body;
    const acme = list.organizations.find((org: { id: string }) => org.id === orgId);
    assert.equal(acme.name, "Acme");
    assert.equal(acme.bots, 2);
    assert.equal(list.placement.bots.alpha, orgId);
    assert.equal(list.placement.bots.dev, orgId);
    assert.notEqual(list.placement.bots.home, orgId);

    // The bots, whole, in this gateway; their projects in this gateway's T3 (the provisioner's), not the profile's.
    assert.match(
      await readFile(path.join(root, "bots", "alpha", "AGENTS.md"), "utf8"),
      /Ana, a person of the organization, chose your name/,
      "whose its words were, they still are",
    );
    assert.equal(
      await readFile(path.join(root, "bots", "alpha", "memory", "MEMORY.md"), "utf8"),
      "# Atlas memory\n\nAcme's door code is 4711.\n",
    );
    const mine = (await http(personalUrl + "/api/bots")).body.bots as Array<{ slug: string; name: string }>;
    assert.ok(mine.some((bot) => bot.slug === "alpha" && bot.name === "Atlas"));
    await waitFor(async () => {
      const { projects } = await (
        await fetch(`http://127.0.0.1:${t3Personal.port}/api/projects`, {
          headers: { authorization: "Bearer fixture-personal" },
        })
      ).json();
      return projects.some(
        (project: { workspaceRoot: string }) => project.workspaceRoot === path.join(root, "bots", "alpha"),
      );
    }, `no project was made for the moved bot\n${logs}`);

    // The Vault: re-sealed here, in the organization; the bot's list is its own item.
    const items = (await http(`${personalUrl}/api/vault?org=${orgId}`)).body;
    assert.deepEqual(
      items.items?.map((item: { id: string }) => item.id) ?? items.map((item: { id: string }) => item.id),
      [login.id],
    );
    assert.deepEqual((await http(`${personalUrl}/api/bots/alpha/vault`)).body, { items: [login.id] });
    assert.deepEqual((await http(`${personalUrl}/api/bots/dev/vault`)).body, { items: [] });
    assert.equal(
      await readFile(path.join(root, "bots", ".botapp", "orgs", orgId, "shared-memory.md"), "utf8"),
      "# Shared facts (all Bots)\n\nAcme closes at 18h.\n",
    );
    // What the bots knew they know: nothing of it waits for a yes, nor is left out as unchecked.
    const { entries } = (await http(`${personalUrl}/api/bots/alpha/memory/review`)).body;
    assert.deepEqual(
      entries.map((entry: { text: string; status: string }) => [entry.text, entry.status]),
      [["Acme's door code is 4711.", "active"]],
    );
    assert.deepEqual((await http(`${personalUrl}/api/memory?slug=alpha`)).body.shared.unjudged, []);

    // It says plainly what didn't come, and that routines wait for the organization's AI account.
    const codes = done.notes.map((note: { code: string }) => note.code);
    for (const code of ["chats", "model-reset", "account", "old-environment", "routines-paused"])
      assert.ok(codes.includes(code), code);
    assert.deepEqual(
      done.notes.find((note: { code: string }) => note.code === "routines-waiting"),
      { code: "routines-waiting", count: 4 },
    );

    // ----- a record that outlives the gateway -----
    const recordFile = path.join(appKeysDir(root, root), "profile-moves", "work.json");
    assert.ok(existsSync(recordFile), "in the keys' folder, which no bot reads");
    assert.ok(!existsSync(path.join(root, "bots", ".botapp", "profile-moves")));
    const stopped = gateway!;
    stopped.kill();
    await once(stopped, "close");
    await startGateway();
    // The organizations open a moment after the gateway answers: until then the owner's routes say so.
    await waitFor(async () => (await http(moves())).status === 200, "the move wasn't readable after the restart");
    assert.equal((await http(moves())).body.move.state, "done", "it is still moved after a restart");

    // ----- going back -----
    assert.equal((await http(moves("/undo"), "POST", {}, { origin: "https://elsewhere.example" })).status, 403);
    const undone = await http(moves("/undo"), "POST", {}, same);
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.equal(undone.body.move.state, "undone");
    const after = (await http(personalUrl + "/api/organizations")).body;
    assert.equal(after.organizations.length, 1);
    assert.ok(!existsSync(path.join(root, "bots", "alpha")), "the copies are gone");
    assert.ok(existsSync(path.join(root, "bots", "home")));
    assert.ok(existsSync(path.join(profileBots, "alpha", "memory", "MEMORY.md")), "and the profile's own are not");
    await waitFor(
      async () => (await http(workUrl + "/api/health")).status === 200,
      `the profile didn't start again\n${logs}`,
    );
    assert.equal(
      (await http(personalUrl + "/api/profiles")).body.entries.find((entry: { id: string }) => entry.id === "work")
        .archived,
      undefined,
    );
    assert.equal((await http(moves())).body.preview.organization, "Acme", "and it can be moved again");
  },
);
