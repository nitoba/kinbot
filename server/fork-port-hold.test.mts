// fork: how a new profile's port stays held until its gateway listens on it (fork-port-hold.mts). Everything here is a
// real socket on loopback, and nothing races: each step waits for the thing it asserts on. The platform is stubbed where
// the answer depends on it, because libuv only takes SO_REUSEPORT on Linux.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import net, { type Server } from "node:net";
import { test } from "node:test";
import { listenOnHeld } from "./fork-listen.mts";
import { bindBesideParent, canHoldPort, listenRefusing } from "./fork-port-hold.mts";
import { bindProfilePort } from "./profiles.mts";

const HOST = "127.0.0.1";
const linuxOnly = { skip: process.platform !== "linux" && "SO_REUSEPORT is trusted on Linux only" };
const closed = (server: Server | null) =>
  new Promise<void>((resolve) => (server?.listening ? server.close(() => resolve()) : resolve()));
const portOf = (server: Server) => (server.address() as net.AddressInfo).port;
/** Whether a plain listener (no reusePort) can take the port: a process that is not part of the hand-off. */
const squat = async (port: number) => {
  const squatter = net.createServer();
  const taken = await new Promise<boolean>((resolve, reject) => {
    squatter.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(false) : reject(error),
    );
    squatter.listen(port, HOST, () => resolve(true));
  });
  await closed(squatter);
  return taken;
};
/** Waits for `done()` to turn true: accepting a connection is asynchronous, so a count is read once it has settled. */
const until = async (done: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !done(); attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done(), "it settled");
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

test("only Linux holds a port: the others get the probe-and-release they had before", () => {
  assert.equal(canHoldPort("linux"), true);
  for (const platform of ["darwin", "win32", "freebsd", "sunos", "aix"] as const)
    assert.equal(canHoldPort(platform), false, platform);
});

for (const platform of ["darwin", "win32"] as const)
  test(`on ${platform} a new profile's port is only probed: it is free again, and nothing is held`, async () => {
    const { port, held } = await bindProfilePort(40_000 + Math.floor(Math.random() * 5000), new Set(), platform);
    assert.equal(held, null, "nothing to hold or hand over");
    assert.ok(port > 0);
    assert.equal(await squat(port), true, "the probe let go of the port");
  });

test(
  "on Linux a new profile's port stays held, and a process outside the hand-off can't take it",
  linuxOnly,
  async () => {
    const { port, held } = await bindProfilePort(40_000 + Math.floor(Math.random() * 5000), new Set(), "linux");
    try {
      assert.ok(held?.listening);
      assert.equal(await squat(port), false, "EADDRINUSE for anyone who doesn't ask to share it");
    } finally {
      await closed(held);
    }
  },
);

test("the port is never free between the hold, the gateway's bind and the hold's release", linuxOnly, async () => {
  const hold = await listenRefusing(0, HOST, true);
  assert.ok(hold);
  const port = portOf(hold);
  let bound = false;
  const gateway = await bindBesideParent(port, HOST, () => {
    bound = true;
  });
  try {
    assert.equal(bound, true, "the gateway says so once it is bound, not before");
    assert.equal(await squat(port), false, "held by both");
    await closed(hold);
    assert.equal(await squat(port), false, "and by the gateway alone once the parent lets go");
  } finally {
    await closed(hold);
    await closed(gateway);
  }
});

test(
  "once the parent lets go every connection reaches the gateway, none is reset by the parent's socket",
  linuxOnly,
  async () => {
    const hold = await listenRefusing(0, HOST, true);
    assert.ok(hold);
    let parentSaw = 0;
    hold.on("connection", () => {
      parentSaw += 1;
    });
    const gateway = await bindBesideParent(portOf(hold), HOST, () => {});
    let gatewaySaw = 0;
    gateway.on("connection", () => {
      gatewaySaw += 1;
    });
    try {
      await closed(hold); // what the parent does when it hears `bound`
      parentSaw = 0;
      const sockets = await Promise.all(
        Array.from({ length: 100 }, async () => {
          const socket = net.connect(portOf(gateway), HOST);
          socket.on("error", () => {});
          await once(socket, "connect");
          return socket;
        }),
      );
      await until(() => gatewaySaw === 100);
      for (const socket of sockets) socket.destroy();
      assert.equal(gatewaySaw, 100);
      assert.equal(parentSaw, 0);
    } finally {
      await closed(hold);
      await closed(gateway);
    }
  },
);

test(
  "a connection that arrives before the HTTP server is ready is refused, never left hanging",
  linuxOnly,
  async () => {
    const gateway = await bindBesideParent(0, HOST, () => {});
    try {
      assert.equal(await fate(portOf(gateway), 2000), "closed");
    } finally {
      await closed(gateway);
    }
  },
);

for (const versions of [{}, { bun: "1.4.5" }] as const)
  test(
    `handing the socket to the HTTP server lifts the refusal and serves (${"bun" in versions ? "Bun" : "Node"}'s way)`,
    // Node's own takeover is not something Bun does: under Bun only the forwarding path is real.
    { skip: linuxOnly.skip || (!("bun" in versions) && !!process.versions.bun && "Node's takeover is Node's own") },
    async () => {
      const gateway = await bindBesideParent(0, HOST, () => {});
      const server = createHttpServer((_req, res) => res.end("served"));
      try {
        assert.equal(gateway.listenerCount("connection"), 1, "the refusal is the only listener");
        listenOnHeld(server, gateway, () => {}, versions);
        // Node's takeover leaves no listener on the held socket; Bun's forwarding adds the one that serves.
        assert.equal(gateway.listenerCount("connection"), "bun" in versions ? 1 : 0, "the refusal is gone");
        const body = await new Promise<string>((resolve, reject) => {
          const request = net.connect(portOf(gateway), HOST, () =>
            request.write(`GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`),
          );
          let text = "";
          request.on("data", (chunk) => {
            text += chunk;
          });
          request.on("end", () => resolve(text));
          request.on("error", reject);
        });
        assert.match(body, /served$/);
      } finally {
        server.close();
        await closed(gateway);
      }
    },
  );

for (const hold of [true, false])
  test(
    `the parent's ${hold ? "hold" : "probe"} refuses a connection instead of accepting it and leaving it open`,
    hold ? linuxOnly : {},
    async () => {
      const listener = await listenRefusing(0, HOST, hold);
      assert.ok(listener);
      try {
        // The kernel accepts it (the port is listening), then the listener hangs up: a connection nothing will answer must not hang.
        assert.equal(await fate(portOf(listener), 2000), "closed");
        assert.equal(listener.listenerCount("connection"), 1, "and that is the listener's only job");
      } finally {
        await closed(listener);
      }
    },
  );

test("a fixed port that is taken is skipped, not an error", async () => {
  const taken = net.createServer();
  await new Promise<void>((resolve) => taken.listen(0, HOST, resolve));
  try {
    assert.equal(await listenRefusing(portOf(taken), HOST, false), null);
  } finally {
    await closed(taken);
  }
});
