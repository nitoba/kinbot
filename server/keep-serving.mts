// An `error` event nobody listens to ends the process. These give one to what goes on after its start: a server that is listening, and
// a connection taken over from HTTP (Node takes its own listener off it).
import type { Server } from "node:net";
import type { Duplex } from "node:stream";

/** For a server once it listens: an error of one connection (no file left to open for it, say) is logged once for its kind, and it goes on. */
export function keepServing(server: Pick<Server, "on" | "removeAllListeners">, log: (line: string) => void) {
  const told = new Set<string>();
  server.removeAllListeners("error"); // the one of its start, which ends the process
  server.on("error", (error: NodeJS.ErrnoException) => {
    const code = error.code ?? error.message;
    if (told.has(code)) return;
    told.add(code);
    log(`a connection couldn't be taken (${code}); the server goes on. Others like it aren't logged.`);
  });
}

/** A connection cut by the other side while Kinbot decides what to do with it is only closed. */
export function closeOnError(socket: Pick<Duplex, "on" | "destroy">) {
  socket.on("error", () => socket.destroy());
}
