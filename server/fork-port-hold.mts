// fork: how a new profile's port stays held between being picked and its gateway listening on it. Upstream hands the
// parent's listening socket to the gateway over Node's "ipc" (a handle in flight); the fork's fd-3 channel (fork-ipc.mts)
// can't carry one. So, on Linux, the parent holds the port with SO_REUSEPORT and the gateway binds beside it:
//
//   1. the parent binds with `reusePort` and refuses what connects (nothing serves the port yet);
//   2. the gateway binds the same port the same way, right at the start, and tells the parent (`bound`);
//   3. the parent closes its socket at once, so from then on only the gateway listens;
//   4. until the gateway has the HTTP server ready, its own socket refuses connections too (a connection nobody
//      will ever answer would hang): `listenOnHeld` takes that refusal off when it hands the socket over.
//
// A process that asks for the port without `reusePort` gets EADDRINUSE the whole time. Only Linux (3.9+) is trusted
// with the flag: libuv answers UV_ENOTSUP on macOS and Windows under Node, and whether Bun ignores it there is not
// known, so elsewhere the port is only probed and let go (the race Threebot had before the hold, which is narrow).
import net, { type Server } from "node:net";

/** The platforms where a held port can be shared with the gateway (SO_REUSEPORT). */
export const canHoldPort = (platform: NodeJS.Platform = process.platform) => platform === "linux";

const refuse = (socket: net.Socket) => socket.destroy();

/**
 * A listener on `port` (0 = any) that refuses connections: the parent's hold when `hold`, else a probe the caller
 * closes. Resolves null when the port is taken (and a fixed port was asked for), so the next one can be tried.
 */
export function listenRefusing(
  port: number,
  host: string,
  hold: boolean,
  make: () => Server = net.createServer,
): Promise<Server | null> {
  return new Promise<Server | null>((resolve, reject) => {
    const listener = make();
    listener.on("connection", refuse);
    listener.once("error", (error: NodeJS.ErrnoException) => {
      if (port !== 0 && (error.code === "EADDRINUSE" || error.code === "EACCES")) resolve(null);
      else reject(error);
    });
    listener.listen({ port, host, ...(hold ? { reusePort: true } : {}) }, () => resolve(listener.unref()));
  });
}

/**
 * The gateway's side: bind `port` beside the parent's held socket, say so (`onBound`, which the parent answers by
 * closing its own), and refuse connections until `listenOnHeld` hands this socket to the HTTP server.
 */
export async function bindBesideParent(
  port: number,
  host: string,
  onBound: () => void,
  make: () => Server = net.createServer,
): Promise<Server> {
  const server = make();
  server.on("connection", refuse);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host, reusePort: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  onBound();
  return server;
}
