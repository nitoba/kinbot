// fork: how a new profile's port stays held until its gateway listens on it (fork-port-hold.mts, #89). Everything here is
// a real socket on loopback and, for the hand-off, a real child process on this runtime (Node or Bun). Nothing races:
// each step waits for the thing it asserts on.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import net, { type Server } from "node:net";
import { test } from "node:test";
import { listenOnHeld } from "./fork-listen.mts";
import { descriptorOf, listenRefusing, PORT_FD, PORT_FD_ENV } from "./fork-port-hold.mts";
import { bindProfilePort } from "./profiles.mts";

const HOST = "127.0.0.1";
const posixOnly = {
  skip: process.platform === "win32" && "Windows has no descriptor to pass: the gateway binds the port itself",
};
const closed = (server: Server | null) =>
  new Promise<void>((resolve) => (server?.listening ? server.close(() => resolve()) : resolve()));
const portOf = (server: Server) => (server.address() as net.AddressInfo).port;
/**
 * Whether another process of the same user can take the port, or bind beside it (`share`, SO_REUSEPORT) and be handed
 * a share of its connections. Off Linux Node answers ENOTSUP to `reusePort`: that is a no too.
 */
const squat = async (port: number, share = false) => {
  const squatter = net.createServer();
  const taken = await new Promise<boolean>((resolve, reject) => {
    squatter.once("error", (error: NodeJS.ErrnoException) =>
      ["EADDRINUSE", "ENOTSUP"].includes(error.code ?? "") ? resolve(false) : reject(error),
    );
    squatter.listen({ port, host: HOST, ...(share ? { reusePort: true } : {}) }, () => resolve(true));
  });
  await closed(squatter);
  return taken;
};
const nobodyElse = async (port: number, when: string) => {
  assert.equal(await squat(port), false, `${when}: another process took the port`);
  assert.equal(await squat(port, true), false, `${when}: another process bound beside it with SO_REUSEPORT`);
};
/** Connects and resolves with how it ended: refused at once, or still open after `ms` (hanging). */
const fate = (port: number, ms: number) =>
  new Promise<"closed" | "open">((resolve) => {
    const socket = net.connect(port, HOST);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve("open");
    }, ms);
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(timer);
      resolve("closed");
    });
  });
const get = (port: number) =>
  new Promise<string>((resolve, reject) => {
    const request = net.connect(port, HOST, () =>
      request.write(`GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`),
    );
    let text = "";
    request.on("data", (chunk) => {
      text += chunk;
    });
    request.on("end", () => resolve(text));
    request.on("error", reject);
  });

/**
 * A stand-in for the profile's gateway: what `gateway.mts` does with an inherited port, on this runtime. It prints
 * `listening <port>` once it took the socket, then waits for a line on stdin before serving, so the test can look at
 * the port while the gateway holds it but nothing serves yet.
 */
const GATEWAY = `
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { listenOnHeld } from ${JSON.stringify(new URL("./fork-listen.mts", import.meta.url).href)};
import { listenInherited } from ${JSON.stringify(new URL("./fork-port-hold.mts", import.meta.url).href)};
const held = await listenInherited(Number(process.env.${PORT_FD_ENV}));
console.log("listening " + held.address().port);
const input = createInterface({ input: process.stdin });
input.once("close", () => process.exit(0)); // the test is gone: never outlive it
input.once("line", () => {
  listenOnHeld(createServer((_req, res) => res.end("from the gateway " + process.pid)), held, () => console.log("serving"));
});
`;
/** Spawns GATEWAY with `held`'s socket on fd 4, as `startOnce` does, and resolves once the parent's copy is closed. */
async function handOff(held: Server): Promise<{ child: ChildProcess; lines: AsyncIterator<string> }> {
  const fd = descriptorOf(held);
  assert.notEqual(fd, null, "the runtime gives the listening socket's descriptor");
  // stdin and stdout are this test's lines to the stand-in; fd 3 is the channel's pipe, as in CHANNEL_STDIO.
  const child = spawn(process.execPath, ["-e", GATEWAY], {
    stdio: ["pipe", "pipe", "inherit", "pipe", fd!],
    env: { ...process.env, [PORT_FD_ENV]: String(PORT_FD) },
  });
  // What the parent does once `spawn` returns: the child already holds its own copy (no wait for the "spawn" event,
  // which `bun test` doesn't deliver).
  await closed(held);
  child.stdout!.setEncoding("utf8");
  async function* read() {
    let buffered = "";
    for await (const chunk of child.stdout!) {
      buffered += chunk;
      for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
        yield buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
      }
    }
  }
  return { child, lines: read() };
}
const next = async (lines: AsyncIterator<string>) => (await lines.next()).value as string;
const stopped = async (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  await once(child, "exit");
};

test("a new profile's port is held as soon as it is picked: nobody else can take it or bind beside it", async () => {
  const { port, held } = await bindProfilePort(40_000 + Math.floor(Math.random() * 5000), new Set());
  try {
    assert.ok(held.listening);
    assert.equal(portOf(held), port);
    await nobodyElse(port, "while the parent holds it");
  } finally {
    await closed(held);
  }
});

test("the hold has a descriptor to pass on Linux and macOS, and none on Windows", () => {
  const listener = net.createServer();
  assert.equal(descriptorOf(listener), null, "not listening yet: nothing to pass");
  return new Promise<void>((resolve) =>
    listener.listen(0, HOST, () => {
      const fd = descriptorOf(listener);
      if (process.platform === "win32") assert.equal(fd, null);
      else assert.ok(Number.isInteger(fd) && fd! > 2, `a descriptor: ${fd}`);
      listener.close(() => resolve());
    }),
  );
});

test(
  "the gateway takes the parent's socket on fd 4: the port is never free or shared, and the profile serves on it",
  { ...posixOnly, timeout: 30_000 },
  async () => {
    const { port, held } = await bindProfilePort(40_000 + Math.floor(Math.random() * 5000), new Set());
    const { child, lines } = await handOff(held);
    try {
      await nobodyElse(port, "right after the parent let go");
      assert.equal(await next(lines), `listening ${port}`, "the gateway listens on the port the parent picked");
      await nobodyElse(port, "while the gateway holds it, not serving yet");
      assert.equal(
        await fate(port, 2000),
        "closed",
        "a connection before the HTTP server is ready is refused, not left hanging",
      );
      child.stdin!.write("serve\n");
      assert.equal(await next(lines), "serving");
      const answers = await Promise.all(Array.from({ length: 50 }, () => get(port)));
      for (const answer of answers)
        assert.match(answer, new RegExp(`from the gateway ${child.pid}$`), "every connection reaches the gateway");
      await nobodyElse(port, "while the gateway serves");
    } finally {
      await stopped(child);
    }
  },
);

for (const versions of [{}, { bun: "1.4.5" }] as const)
  test(
    `handing the socket to the HTTP server lifts the refusal and serves (${"bun" in versions ? "Bun" : "Node"}'s way)`,
    // Node's own takeover is not something Bun does: under Bun only the forwarding path is real.
    { skip: !("bun" in versions) && !!process.versions.bun && "Node's takeover is Node's own" },
    async () => {
      const listener = await listenRefusing(0, HOST);
      assert.ok(listener);
      const server = createHttpServer((_req, res) => res.end("served"));
      try {
        assert.equal(listener.listenerCount("connection"), 1, "the refusal is the only listener");
        listenOnHeld(server, listener, () => {}, versions);
        // Node's takeover leaves no listener on the held socket; Bun's forwarding adds the one that serves.
        assert.equal(listener.listenerCount("connection"), "bun" in versions ? 1 : 0, "the refusal is gone");
        assert.match(await get(portOf(listener)), /served$/);
      } finally {
        server.close();
        await closed(listener);
      }
    },
  );

test("the parent's hold refuses a connection instead of accepting it and leaving it open", async () => {
  const listener = await listenRefusing(0, HOST);
  assert.ok(listener);
  try {
    // The kernel accepts it (the port is listening), then the listener hangs up: a connection nothing will answer must not hang.
    assert.equal(await fate(portOf(listener), 2000), "closed");
    assert.equal(listener.listenerCount("connection"), 1, "and that is the listener's only job");
  } finally {
    await closed(listener);
  }
});

test("a fixed port that is taken is skipped, not an error", async () => {
  const taken = net.createServer();
  await new Promise<void>((resolve) => taken.listen(0, HOST, resolve));
  try {
    assert.equal(await listenRefusing(portOf(taken), HOST), null);
  } finally {
    await closed(taken);
  }
});
