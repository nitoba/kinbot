// fork: PORT=0 under Bun. The gateway binds a plain `net` server first (so it knows its port before anything reads
// it) and hands that listener to the HTTP server. Node's `server.listen(netServer)` takes it over; Bun accepts the
// connections at the OS level but never gives them to the HTTP server, so every request hangs (found in
// docs/design/BUN.md, slice 3). Under Bun the held listener forwards each connection to the HTTP server instead.
import type { Server as HttpServer } from "node:http";
import type { Server as NetServer } from "node:net";

/** Serve the HTTP `server` on the already listening `held`, then call `onListening`. Node's own takeover is untouched. */
export function listenOnHeld(
  server: HttpServer,
  held: NetServer,
  onListening: () => void,
  versions: Record<string, string | undefined> = process.versions,
): void {
  // Until now the held socket refused what connected (a connection nobody answers would hang): from here it is served.
  held.removeAllListeners("connection");
  if (!versions.bun) {
    server.listen(held, onListening);
    return;
  }
  held.on("connection", (socket) => server.emit("connection", socket));
  // `listen` calls back asynchronously, and the gateway's startup line must come after this call returns.
  queueMicrotask(onListening);
}
