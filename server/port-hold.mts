// How a new profile's port stays held between being picked and its gateway listening on it (#89). Upstream hands
// the parent's listening socket to the gateway over Node's "ipc" (a handle in flight); Kinbot's fd-3 channel
// (ipc.mts) can't carry one. Instead the socket's descriptor is inherited, as any stdio entry is:
//
//   1. the parent binds the port (a plain listener, no SO_REUSEPORT) and refuses what connects;
//   2. it spawns the gateway with that descriptor on fd 4 (`PORT_FD`, `KINBOT_PROFILE_PORT_FD`), then closes its own
//      copy: from then on only the gateway has the socket, and it was never unbound;
//   3. the gateway listens on fd 4 and refuses connections until `listenOnHeld` gives it to the HTTP server (a
//      connection nobody will ever answer would hang).
//
// Nobody else can take or share the port at any point: a second bind gets EADDRINUSE, with or without `reusePort`,
// because the socket never asked for it. This works under Node and Bun on Linux and macOS. Where the runtime has no
// descriptor to give (Windows), the parent lets go right before the spawn and the gateway binds the port itself.
import net, { type Server } from "node:net";

/** The descriptor the gateway finds its listening socket on: after stdin, stdout, stderr and the channel (fd 3). */
export const PORT_FD = 4;
/** Set by the parent when the gateway's port is on `PORT_FD`. */
export const PORT_FD_ENV = "KINBOT_PROFILE_PORT_FD";

const refuse = (socket: net.Socket) => socket.destroy();

/**
 * A listener on `port` (0 = any) that refuses connections: the parent's hold. Resolves null when the port is taken
 * (and a fixed port was asked for), so the next one can be tried.
 */
export function listenRefusing(
  port: number,
  host: string,
  make: () => Server = net.createServer,
): Promise<Server | null> {
  return new Promise<Server | null>((resolve, reject) => {
    const listener = make();
    listener.on("connection", refuse);
    listener.once("error", (error: NodeJS.ErrnoException) => {
      if (port !== 0 && (error.code === "EADDRINUSE" || error.code === "EACCES")) resolve(null);
      else reject(error);
    });
    listener.on("error", () => {}); // one connection's, once it listens: it is refused anyway
    listener.listen({ port, host }, () => resolve(listener.unref()));
  });
}

/**
 * The listening socket's descriptor, to put in a child's `stdio`, or null where the runtime has none to give: Windows
 * (libuv reports -1), or a runtime whose listener doesn't expose one. Node and Bun both keep it on `_handle.fd`.
 */
export function descriptorOf(listener: Server): number | null {
  // oxlint-disable-next-line no-underscore-dangle -- the descriptor is only on the handle; neither runtime has a public way
  const fd = (listener as unknown as { _handle?: { fd?: unknown } | null })._handle?.fd;
  return typeof fd === "number" && Number.isInteger(fd) && fd >= 0 ? fd : null;
}

/** The gateway's side: listen on the socket the parent passed on `fd`, refusing connections until `listenOnHeld`. */
export async function listenInherited(fd: number, make: () => Server = net.createServer): Promise<Server> {
  const server = make();
  server.on("connection", refuse);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ fd }, () => {
      server.off("error", reject);
      server.on("error", () => {}); // one connection's, until `listenOnHeld`
      resolve();
    });
  });
  return server;
}
