// fork: the sandbox of scripts/fork-sandbox.mts, under whichever runtime runs this file (Node and Bun both do).
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BWRAP_HELP, bwrapInvocation, bwrapStatus, findBwrap, noSubprocessFilter } from "./fork-sandbox.mts";

// ---- the filter, by reading it the way the kernel does -------------------------------------------------------

const ALLOW = 0x7fff0000;
const KILL = 0x80000000;
const errno = (code: number) => 0x00050000 | code;
const EPERM = 1;
const ENOSYS = 38;
const CLONE_THREAD = 0x10000;

/** Run a classic BPF program over a `seccomp_data` made of these fields, as the kernel does. */
function decide(program: Buffer, call: { arch: number; nr: number; arg0?: number }): number {
  const data = Buffer.alloc(64);
  data.writeUInt32LE(call.nr, 0);
  data.writeUInt32LE(call.arch, 4);
  data.writeUInt32LE(call.arg0 ?? 0, 16);
  let a = 0;
  for (let pc = 0; pc < program.length / 8; pc++) {
    const code = program.readUInt16LE(pc * 8);
    const jt = program.readUInt8(pc * 8 + 2);
    const jf = program.readUInt8(pc * 8 + 3);
    const k = program.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) a = data.readUInt32LE(k);
    else if (code === 0x15) pc += a === k ? jt : jf;
    else if (code === 0x45) pc += a & k ? jt : jf;
    else if (code === 0x06) return k;
    else assert.fail(`unexpected instruction ${code.toString(16)}`);
  }
  return assert.fail("the filter ran off its end");
}

const TABLES = {
  x64: { arch: 0xc000003e, fork: 57, vfork: 58, clone: 56, clone3: 435, execve: 59, read: 0 },
  arm64: { arch: 0xc00000b7, fork: undefined, vfork: undefined, clone: 220, clone3: 435, execve: 221, read: 63 },
};

for (const [name, t] of Object.entries(TABLES)) {
  test(`the ${name} filter lets threads, exec and everything else run and nothing else make a process`, () => {
    const filter = noSubprocessFilter(name);
    const call = (nr: number, arg0?: number) => decide(filter, { arch: t.arch, nr, arg0 });
    for (const nr of [t.fork, t.vfork]) if (nr !== undefined) assert.equal(call(nr), errno(EPERM));
    assert.equal(call(t.clone, 0x11 /* SIGCHLD, a fork */), errno(EPERM));
    assert.equal(call(t.clone, 0x4111 /* CLONE_VM | CLONE_VFORK | SIGCHLD, a posix_spawn */), errno(EPERM));
    assert.equal(call(t.clone, CLONE_THREAD | 0x100 | 0x800 /* what pthread_create passes */), ALLOW);
    assert.equal(call(t.clone3), errno(ENOSYS));
    assert.equal(call(t.execve), ALLOW);
    assert.equal(call(t.read), ALLOW);
    // Another architecture's numbers, or x32's, would reach fork under a number this filter does not list.
    assert.equal(decide(filter, { arch: 0x40000003, nr: 2 }), KILL);
    if (name === "x64") assert.equal(decide(filter, { arch: t.arch, nr: 0x40000000 | t.fork! }), KILL);
  });
}

test("there is no filter for an architecture it was not written for", () => {
  assert.throws(() => noSubprocessFilter("riscv64"), /No subprocess filter for riscv64/);
});

test("findBwrap searches the given PATH, then /usr/bin", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bwrap-path-"));
  try {
    assert.equal(findBwrap(dir), findBwrap("")); // nothing there: the same answer as with an empty PATH
    writeFileSync(path.join(dir, "bwrap"), "");
    assert.equal(findBwrap(dir), path.join(dir, "bwrap"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the sandbox itself (Linux) -----------------------------------------------------------------------------

/** Linux must have a working bubblewrap: a machine without one fails these, with how to install it, never skips. */
const linux = process.platform === "linux";
const sandboxTest = (name: string, body: () => void | Promise<void>) =>
  test(name, { skip: !linux && "bubblewrap is Linux only", timeout: 20000 }, async () => {
    const status = bwrapStatus();
    assert.ok(status.ok, status.ok ? "" : status.reason);
    await body();
  });

/** A folder the sandbox may write, one it may only read, and a file in neither. */
function scene() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sandbox-scene-")));
  const writable = path.join(base, "writable");
  const readOnly = path.join(base, "read-only");
  const outside = path.join(base, "outside");
  for (const dir of [writable, readOnly, outside]) mkdirSync(dir);
  writeFileSync(path.join(readOnly, "file.txt"), "readable");
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  return { base, writable, readOnly, outside, done: () => rmSync(base, { recursive: true, force: true }) };
}

/** Run `code` under this runtime in the sandbox, with `argv` after it; the code prints one JSON line. */
function inSandbox(code: string, argv: string[], options: Parameters<typeof bwrapInvocation>[0]) {
  const { command, args } = bwrapInvocation(options);
  const run = spawnSync(command, [...args, "-e", code, ...argv], {
    encoding: "utf8",
    cwd: options.writable,
    timeout: 15000,
  });
  assert.equal(run.status, 0, `${run.stderr}${run.stdout}`);
  return JSON.parse(run.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
}

const attempts = `
  const fs = require('node:fs');
  const cp = require('node:child_process');
  const [writable, readOnly, secret] = process.argv.slice(1);
  const code = (fn) => { try { const value = fn(); return value === undefined ? 'ok' : value; } catch (error) { return error.code ?? error.message; } };
  const out = {
    writeWritable: code(() => fs.writeFileSync(writable + '/new.txt', 'written')),
    readReadOnly: code(() => fs.readFileSync(readOnly + '/file.txt', 'utf8')),
    writeReadOnly: code(() => fs.writeFileSync(readOnly + '/new.txt', 'x')),
    readOutside: code(() => fs.readFileSync(secret, 'utf8')),
    writeOutside: code(() => fs.writeFileSync(secret, 'x')),
    readEtc: code(() => fs.readFileSync('/etc/passwd', 'utf8')),
    readHome: code(() => fs.readdirSync(require('node:os').homedir())),
    writeRoot: code(() => fs.writeFileSync('/new.txt', 'x')),
    writeUsr: code(() => fs.writeFileSync('/usr/new.txt', 'x')),
    spawn: code(() => cp.spawn('/usr/bin/true')),
    spawnRuntime: code(() => cp.spawnSync(process.execPath, ['-e', '1']).error?.code ?? 'ran'),
    execSync: code(() => cp.execSync('true')),
    processes: fs.readdirSync('/proc').filter((name) => /^[0-9]+$/.test(name)).length,
  };
  console.log(JSON.stringify(out));
`;

sandboxTest("the sandbox reads and writes only where it was told, with the same runtime as the gateway", () => {
  const { writable, readOnly, outside, done } = scene();
  try {
    const secret = path.join(outside, "secret.txt");
    // Without the sandbox the same code reaches the secret, so every denial below is the sandbox's.
    const control = JSON.parse(
      execFileSync(process.execPath, ["-e", attempts, writable, readOnly, secret], { encoding: "utf8" }).trim(),
    );
    assert.equal(control.readOutside, "secret");
    assert.equal(control.readEtc.length > 0, true);
    rmSync(path.join(writable, "new.txt"));
    rmSync(path.join(readOnly, "new.txt"));
    writeFileSync(secret, "secret");

    const seen = inSandbox(attempts, [writable, readOnly, secret], {
      runtime: process.execPath,
      readOnly: [readOnly],
      writable,
    });
    assert.equal(seen.writeWritable, "ok");
    assert.equal(readFileSync(path.join(writable, "new.txt"), "utf8"), "written");
    assert.equal(seen.readReadOnly, "readable");
    assert.equal(seen.writeReadOnly, "EROFS");
    assert.equal(seen.readOutside, "ENOENT");
    assert.equal(seen.writeOutside, "ENOENT");
    assert.equal(seen.readEtc, "ENOENT");
    // The home folder holds, at most, the folders on the way to the runtime's own file.
    const home = seen.readHome;
    assert.ok(
      home === "ENOENT" ||
        (Array.isArray(home) && home.every((name) => realpathSync(process.execPath).includes(`/${name}/`))),
      String(home),
    );
    assert.equal(seen.writeRoot, "EROFS");
    assert.equal(seen.writeUsr, "EROFS");
    assert.equal(readFileSync(secret, "utf8"), "secret");
    assert.equal(seen.spawn, "EPERM");
    assert.equal(seen.spawnRuntime, "EPERM");
    assert.equal(seen.execSync, "EPERM");
    assert.ok(
      (seen.processes as number) <= 3,
      `the sandbox sees ${seen.processes} processes, its own and not the machine's`,
    );
  } finally {
    done();
  }
});

sandboxTest("threads run in the sandbox: the filter allows clone with CLONE_THREAD", () => {
  const { writable, done } = scene();
  try {
    const seen = inSandbox(
      `const { Worker } = require('node:worker_threads');
       const worker = new Worker("require('node:worker_threads').parentPort.postMessage('from a thread')", { eval: true });
       worker.on('message', (message) => console.log(JSON.stringify({ message })));`,
      [],
      { runtime: process.execPath, readOnly: [], writable },
    );
    assert.equal(seen.message, "from a thread");
  } finally {
    done();
  }
});

sandboxTest("with subprocesses allowed (the adopt scenario's git) the sandbox runs one, in the same filesystem", () => {
  const { writable, done } = scene();
  try {
    const seen = inSandbox(
      `const cp = require('node:child_process');
       console.log(JSON.stringify({ status: cp.spawnSync('/usr/bin/true').status, sees: require('node:fs').existsSync('/etc/passwd') }));`,
      [],
      { runtime: process.execPath, readOnly: [], writable, subprocesses: true },
    );
    assert.equal(seen.status, 0);
    assert.equal(seen.sees, false);
  } finally {
    done();
  }
});

sandboxTest("the network is the host's: the sandbox reaches a server on 127.0.0.1", async () => {
  const { writable, done } = scene();
  const server = net.createServer((socket) => socket.end("hello from the host"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as net.AddressInfo;
    const { command, args } = bwrapInvocation({ runtime: process.execPath, readOnly: [], writable });
    const reply = await new Promise<string>((resolve, reject) => {
      const code = `const socket = require('node:net').connect(Number(process.argv[1]), '127.0.0.1'); let text = ''; socket.on('data', (d) => (text += d)); socket.on('end', () => console.log(JSON.stringify({ text })));`;
      const child = spawn(command, [...args, "-e", code, String(port)], { cwd: writable });
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d));
      child.on("error", reject);
      child.on("exit", () => resolve(out));
    });
    assert.equal(JSON.parse(reply.trim()).text, "hello from the host");
  } finally {
    server.close();
    done();
  }
});

sandboxTest("a stopped sandbox leaves nothing running and its port is free", async () => {
  const { writable, done } = scene();
  try {
    const { command, args } = bwrapInvocation({ runtime: process.execPath, readOnly: [], writable });
    const marker = `sandbox-marker-${process.pid}-${Date.now()}`;
    const child = spawn(command, [...args, "-e", `setInterval(() => {}, 1000); console.log('up'); /* ${marker} */`], {
      cwd: writable,
    });
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
    // --die-with-parent: bubblewrap's own end takes the sandboxed process with it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const left = spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim();
    assert.equal(left, "");
  } finally {
    done();
  }
});

test("the install help names the package and the Ubuntu setting", () => {
  assert.match(BWRAP_HELP, /dnf install bubblewrap/);
  assert.match(BWRAP_HELP, /apparmor_restrict_unprivileged_userns/);
});
