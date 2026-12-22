// (#168) The owner's Podman and Docker sockets: gone from a bot's session (real bubblewrap, a HOME and runtime folders made for the test;
// the sockets are the test's own, never a real engine's) unless the owner allowed that one bot, and what keeps that choice.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "./testdirs.mts"; // The real path: macOS's /var is a link
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createContainerAccess, createContainerAccessRoutes } from "./container-access.mts";
import {
  applyClaudeHardening,
  bwrapStatus,
  CONTAINER_BOTS_NAME,
  containerSocketsOf,
  installWrapper,
  isolationPlan,
  removeClaudeHardening,
  renderWrapper,
  writeBotWorktrees,
  writeContainerBots,
} from "./isolation.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { later } from "./test-cleanup.mts";
import { needsSandboxHost } from "./test-platform.mts";

const bwrap = bwrapStatus();
const needsBwrap = { skip: !bwrap.ok && (bwrap.ok ? "" : bwrap.reason) };

/** A temp HOME with the bots `alpha` and `beta`, a project a bot was made from, the owner's folder, and runtime folders. */
function install(t: TestContext, { bin = (bwrap as { bwrap: string }).bwrap }: { bin?: string } = {}) {
  const [root, runtime] = ["cont-", "cont-run-"].map((name) => mkdtempSync(path.join(tmpdir(), name))) as [
    string,
    string,
  ];
  // Apart from the home, under a folder that isn't the user's (a TMPDIR can be): what is above the home is held in place, which would
  // cover this one, and the real one is `/run`.
  const system = mkdtempSync("/tmp/cont-sys-");
  later(t, () => [root, runtime, system].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const l = {
    root,
    runtime,
    system,
    home,
    alpha: path.join(botsRoot, "alpha"),
    beta: path.join(botsRoot, "beta"),
    project: path.join(root, "project"),
    own: path.join(root, "own"),
    engine: path.join(root, "engine", "my.sock"),
  };
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: runtime,
    adoptedProjects: [l.project],
    containers: { systemDir: system, sockets: [l.engine] },
  });
  for (const dir of [...plan.required, l.alpha, l.beta, l.project, l.own, path.dirname(l.engine)])
    mkdirSync(dir, { recursive: true });
  const fake = path.join(root, "fake-claude");
  ownersConversations(plan);
  const wrapper = installWrapper({
    binDir: path.join(kinbotHome, "bin"),
    script: renderWrapper({ bwrap: bin, claude: fake, plan }),
  });
  const write = (script: string) => {
    writeFileSync(fake, `#!/bin/sh\n${script}\n`);
    chmodSync(fake, 0o755);
  };
  const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH!, HOME: home, ...extra });
  const run = (cwd: string, script: string, extra?: Record<string, string>) => {
    write(script);
    const result = spawnSync(wrapper, [], { cwd, env: env(extra), encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result;
  };
  /** The sockets of `files` a session in `cwd` sees. */
  const seen = (cwd: string, files: string[], extra?: Record<string, string>) =>
    run(cwd, files.map((file) => `[ -S '${file}' ] && echo '${file}'`).join("\n") + "\ntrue", extra)
      .stdout.split("\n")
      .filter(Boolean);
  return { ...l, plan, wrapper, write, run, seen, env };
}

/** A socket of the test's own. */
async function socket(t: TestContext, file: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const server = net.createServer((one) => one.end()).listen(file);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  later(t, () => void server.close());
  return file;
}

/** Every place a Podman or Docker socket can be, with one made in each. */
async function engines(t: TestContext, l: ReturnType<typeof install>) {
  return Promise.all(
    [
      path.join(l.runtime, "podman", "podman.sock"),
      path.join(l.runtime, "docker.sock"),
      path.join(l.runtime, "libpod", "tmp", "attach"),
      path.join(l.system, "docker.sock"),
      path.join(l.system, "podman", "podman.sock"),
      path.join(l.home, ".docker", "run", "docker.sock"),
      path.join(l.home, ".docker", "desktop", "docker.sock"),
      l.engine,
    ].map((file) => socket(t, file)),
  );
}

test(
  "no Podman or Docker socket in a bot's session, a project's or a broken worktree's; the owner's has them all",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const sockets = await engines(t, l);
    const others = [
      await socket(t, path.join(l.runtime, "wayland-0")),
      await socket(t, path.join(l.system, "dbus", "system_bus_socket")),
    ];
    symlinkSync(path.join(l.runtime, "podman", "podman.sock"), path.join(l.home, "link.sock"));
    symlinkSync("wayland-0", path.join(l.runtime, "wayland-link"));
    const worktree = path.join(l.home, ".t3", "worktrees", "w");
    mkdirSync(worktree, { recursive: true });
    writeFileSync(path.join(worktree, ".git"), "gitdir: /nowhere\n");
    const all = [...sockets, path.join(l.home, "link.sock"), path.join(l.runtime, "wayland-link"), ...others];
    // (#168) The screen and the system bus go with them (`desktop-access.test.mts`).
    for (const cwd of [l.alpha, l.beta, l.project, worktree]) assert.deepEqual(l.seen(cwd, all), [], cwd);
    assert.deepEqual(l.seen(l.own, all), all, "the owner's own sessions are as they were");
    assert.equal(l.run(l.alpha, `stat -c %a '${l.runtime}'`).stdout.trim(), "700");
  },
);

test("the bot the owner allowed keeps them, and no other", needsBwrap, async (t) => {
  const l = install(t);
  const sockets = await engines(t, l);
  await writeContainerBots(l.plan, [l.alpha]);
  assert.deepEqual(l.seen(l.alpha, sockets), sockets);
  const inside = path.join(l.alpha, "src");
  mkdirSync(inside);
  assert.deepEqual(l.seen(inside, sockets), sockets);
  for (const cwd of [l.beta, l.project]) assert.deepEqual(l.seen(cwd, sockets), [], cwd);
  const worktrees = path.join(l.home, ".t3", "worktrees");
  for (const name of ["a", "b"]) mkdirSync(path.join(worktrees, name), { recursive: true });
  await writeBotWorktrees(
    l.plan,
    new Map([
      [path.join(worktrees, "a"), l.alpha],
      [path.join(worktrees, "b"), l.beta],
    ]),
  );
  assert.deepEqual(l.seen(path.join(worktrees, "a"), sockets), sockets, "its own worktree");
  assert.deepEqual(l.seen(path.join(worktrees, "b"), sockets), []);
  await writeContainerBots(l.plan, [l.project]);
  assert.deepEqual(l.seen(l.project, sockets), sockets);
  assert.deepEqual(l.seen(l.alpha, sockets), [], "taken away: from its next session");
});

test("a bot can't add itself to the list", needsBwrap, (t) => {
  const l = install(t);
  const list = path.join(l.home, ".kinbot", "bin", CONTAINER_BOTS_NAME);
  l.run(l.alpha, `echo '${l.alpha}' > '${list}' 2>/dev/null; rm -f '${list}' 2>/dev/null; true`);
  assert.ok(!existsSync(list));
});

test("a socket made, or made again, while the session runs isn't there either", needsBwrap, async (t) => {
  const l = install(t);
  const first = net.createServer().listen(path.join(l.runtime, "docker.sock"));
  await new Promise<void>((resolve) => first.once("listening", resolve));
  const system = await socket(t, path.join(l.system, "docker.sock"));
  const files = [path.join(l.runtime, "docker.sock"), path.join(l.runtime, "podman", "podman.sock"), system];
  const go = path.join(l.alpha, "go");
  l.write(
    `echo ready; while [ ! -e '${go}' ]; do sleep 0.05; done; ${files.map((file) => `[ -S '${file}' ] && echo '${file}'`).join("; ")}; echo end`,
  );
  const child = spawn(l.wrapper, [], { cwd: l.alpha, env: l.env() });
  later(t, () => void child.kill());
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  while (!out.includes("ready")) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise<void>((resolve) => first.close(() => resolve()));
  unlinkSync(system);
  for (const file of files) await socket(t, file);
  writeFileSync(go, "");
  await new Promise((resolve) => child.once("close", resolve));
  assert.equal(out, "ready\nend\n");
});

test(
  "DOCKER_HOST and CONTAINER_HOST: the socket they name is hidden, and they are gone from a bot's session only",
  needsBwrap,
  async (t) => {
    const l = install(t);
    const custom = await socket(t, path.join(l.root, "elsewhere", "d.sock"));
    const env = { DOCKER_HOST: `unix://${custom}`, CONTAINER_HOST: "ssh://me@box/run/podman.sock" };
    assert.deepEqual(l.seen(l.alpha, [custom], env), []);
    assert.deepEqual(l.seen(l.own, [custom], env), [custom]);
    const names = 'echo "${DOCKER_HOST:-none} ${CONTAINER_HOST:-none}"';
    assert.equal(l.run(l.alpha, names, env).stdout, "none none\n");
    assert.equal(l.run(l.own, names, env).stdout, `${env.DOCKER_HOST} ${env.CONTAINER_HOST}\n`);
    await writeContainerBots(l.plan, [l.alpha]);
    assert.equal(l.run(l.alpha, names, env).stdout, `${env.DOCKER_HOST} ${env.CONTAINER_HOST}\n`);
    assert.deepEqual(containerSocketsOf({ DOCKER_HOST: "unix:///a/../b.sock", CONTAINER_HOST: "tcp://h:1" }), [
      "/b.sock",
    ]);
    assert.deepEqual(containerSocketsOf({ DOCKER_HOST: "unix://rel", CONTAINER_HOST: "" }), []);
  },
);

test("a session starts whatever the runtime folders are", needsBwrap, async (t) => {
  const l = install(t);
  const other = path.join(l.root, "xdg");
  const inXdg = await socket(t, path.join(other, "podman", "podman.sock"));
  assert.deepEqual(l.seen(l.alpha, [inXdg], { XDG_RUNTIME_DIR: other }), [], "T3's own runtime folder too");
  const dangling = path.join(l.runtime, "dangling");
  symlinkSync("/nowhere", dangling);
  mkdirSync(path.join(l.runtime, "with space ' quote"));
  const closed = path.join(l.runtime, "closed");
  mkdirSync(closed, { mode: 0o000 });
  for (const XDG_RUNTIME_DIR of ["", "/nowhere", "/", l.home, l.alpha, "relative", "/dev/null", "/etc"])
    assert.equal(l.run(l.alpha, "echo ok", { XDG_RUNTIME_DIR }).stdout, "ok\n", XDG_RUNTIME_DIR);
  chmodSync(closed, 0o700);
  rmSync(l.runtime, { recursive: true });
  assert.equal(l.run(l.alpha, "echo ok").stdout, "ok\n", "no runtime folder");
  // A list nobody could have written right.
  writeFileSync(l.plan.containers.allowed, "\n/\n..\nalpha\n/*\n" + l.alpha + "/x");
  const system = await socket(t, path.join(l.system, "docker.sock"));
  assert.deepEqual(l.seen(l.alpha, [system]), []);
});

test(
  "where the folder can't be emptied, what is there is covered; where that fails too, the session starts and says so",
  needsBwrap,
  async (t) => {
    for (const [refuses, ok] of [
      ["*--perms*", true],
      ["*podman*|*--perms*", false],
    ] as const) {
      const dir = mkdtempSync(path.join(tmpdir(), "cont-bw-"));
      later(t, () => rmSync(dir, { recursive: true, force: true }));
      const bin = path.join(dir, "bwrap");
      writeFileSync(
        bin,
        `#!/bin/sh\ncase "$*" in ${refuses}) exit 1 ;; esac\nexec ${(bwrap as { bwrap: string }).bwrap} "$@"\n`,
      );
      chmodSync(bin, 0o755);
      const l = install(t, { bin });
      const sockets = [
        await socket(t, path.join(l.runtime, "podman", "podman.sock")),
        await socket(t, path.join(l.runtime, "docker.sock")),
        await socket(t, path.join(l.system, "docker.sock")),
      ];
      assert.deepEqual(l.seen(l.alpha, sockets), ok ? [] : sockets, refuses);
      const said = l.run(l.alpha, "true").stderr;
      if (ok) assert.equal(said, "");
      else assert.match(said, /Podman and Docker sockets couldn't be hidden/);
    }
  },
);

test("only a bot's folder goes on the wrapper's list", needsSandboxHost, async (t) => {
  const l = install(t, { bin: "/usr/bin/bwrap" });
  const bots = path.dirname(l.alpha);
  assert.deepEqual(
    await writeContainerBots(l.plan, [l.home, bots, "/", path.join(l.alpha, "x"), l.own, l.alpha, l.alpha, l.project]),
    [l.alpha, l.project].toSorted(),
  );
});

const network = (settings: any) => settings.sandbox.network;
test("Claude's own sandbox lets the allowed bot open a socket, and takes it back exactly", needsSandboxHost, (t) => {
  const l = install(t, { bin: "/usr/bin/bwrap" });
  const options = { plan: l.plan, botDir: l.alpha };
  assert.equal(network(applyClaudeHardening({}, options).settings), undefined);
  const { settings, record } = applyClaudeHardening({}, { ...options, containers: true });
  assert.deepEqual(network(settings), { allowAllUnixSockets: true });
  assert.deepEqual(removeClaudeHardening(settings, record), {});
});

/** The store on a temp folder, with the bots `alpha` and `beta`. */
function store(t: TestContext, over: Partial<Parameters<typeof createContainerAccess>[0]> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "cont-store-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "container-access.json");
  const lists: string[][] = [];
  const access = createContainerAccess({
    file,
    bots: async () => ["alpha", "beta"].map((slug) => ({ slug, workspaceRoot: `/bots/${slug}` })),
    publish: async (folders) => void lists.push(folders),
    ...over,
  });
  return { access, file, lists };
}

test("the choice: kept, told to the wrapper, and gone with the bot", async (t) => {
  const { access, file, lists } = store(t);
  assert.equal(await access.allowed("alpha"), false);
  await access.forget("alpha");
  assert.deepEqual(lists, [], "nothing to take away, nothing written");
  await access.set("alpha", true);
  assert.equal(await access.allowed("alpha"), true);
  assert.equal(await access.allowed("beta"), false);
  assert.deepEqual(lists.at(-1), ["/bots/alpha"]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), ["alpha"]);
  await access.set("gone", true);
  assert.deepEqual(lists.at(-1), ["/bots/alpha"], "a bot that isn't there has no folder");
  await access.forget("alpha");
  assert.equal(await access.allowed("alpha"), false);
  assert.deepEqual(lists.at(-1), []);
});

test("a file that can't be read allows nobody, and a failure never leaves a bot with more than was saved", async (t) => {
  const broken = store(t);
  for (const text of ["not json", '{"alpha":true}', "null"]) {
    writeFileSync(broken.file, text);
    assert.equal(await broken.access.allowed("alpha"), false, text);
  }
  await broken.access.sync();
  assert.deepEqual(broken.lists.at(-1), []);
  const closed = store(t, {
    beforeWrite: () => {
      throw new Error("the keys' folder can't be trusted");
    },
  });
  await assert.rejects(closed.access.set("alpha", true), /can't be trusted/);
  assert.equal(await closed.access.allowed("alpha"), false);
  assert.deepEqual(closed.lists, [], "the wrapper was told nothing");
});

test("the route: only from the page, confirmed, for a bot of this machine", async (t) => {
  const { access } = store(t);
  const applied: string[] = [];
  let origin = true;
  const routes = createContainerAccessRoutes({
    access,
    send: (res, status, body) => void res.writeHead(status).end(JSON.stringify(body)),
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text);
    },
    requireJson: () => {},
    checkOrigin: () => origin,
    getBot: async (slug) => (["alpha", "far"].includes(slug) ? { slug } : null),
    isRemote: async (bot) => bot.slug === "far",
    apply: async (slug) => void applied.push(slug),
  });
  const server = http.createServer((req, res) => {
    void routes.handle(req, res, new URL(req.url!, "http://x")).then((done) => done || res.writeHead(418).end("{}"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => void server.close());
  const call = async (slug: string, body: unknown, method = "PUT") => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bots/${slug}/containers`, {
      method,
      ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
    });
    return [res.status, ((await res.json()) as { code?: string }).code];
  };
  assert.deepEqual(await call("alpha", {}, "GET"), [405, undefined]);
  assert.deepEqual(await call("alpha", { allowed: "yes" }), [400, undefined]);
  assert.deepEqual(await call("nobody", { allowed: true, confirmed: true }), [404, undefined]);
  assert.deepEqual(await call("far", { allowed: true, confirmed: true }), [409, undefined]);
  assert.deepEqual(await call("alpha", { allowed: true }), [409, "confirm-containers"]);
  origin = false;
  assert.deepEqual(await call("alpha", { allowed: true, confirmed: true }), [403, undefined]);
  origin = true;
  assert.equal(await access.allowed("alpha"), false);
  assert.deepEqual(applied, []);
  assert.deepEqual(await call("alpha", { allowed: true, confirmed: true }), [200, undefined]);
  assert.equal(await access.allowed("alpha"), true);
  assert.deepEqual(await call("alpha", { allowed: false }), [200, undefined], "taking it away needs no question");
  assert.equal(await access.allowed("alpha"), false);
  assert.deepEqual(applied, ["alpha", "alpha"]);
});
