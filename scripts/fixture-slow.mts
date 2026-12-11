// A slow door to a fixture, to see what the app shows while it waits (`--slow MS`): every `/api` answer is held for MS
// milliseconds, the rest passes as it is. Loopback only, like the fixture. Event streams open at once: a held one would look
// like a connection that is down, not like an answer on its way.
import { createServer, request, type IncomingMessage } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

const held = (incoming: IncomingMessage) =>
  (incoming.url ?? "").startsWith("/api/") && !`${incoming.headers.accept ?? ""}`.includes("event-stream");

export async function startSlowDoor(gateway: string, ms: number, port = 0) {
  if (!Number.isFinite(ms) || ms < 0 || ms > 60_000) throw new Error("--slow takes milliseconds, 0 to 60000.");
  const { hostname, port: gatewayPort } = new URL(gateway);
  const target = { host: hostname, port: Number(gatewayPort) };
  const sockets = new Set<Socket>();
  // The Host header goes through untouched, so the gateway sees one origin: this door's.
  const server = createServer((incoming, outgoing) => {
    const pass = () => {
      const onward = request(
        { ...target, method: incoming.method, path: incoming.url, headers: incoming.headers },
        (answer) => {
          outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(outgoing);
        },
      );
      onward.on("error", () => outgoing.destroy());
      outgoing.on("close", () => onward.destroy());
      incoming.pipe(onward);
    };
    if (held(incoming)) setTimeout(pass, ms);
    else pass();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  // The T3 socket: the same bytes both ways.
  server.on("upgrade", (incoming, socket, head) => {
    // Bun hands an upgraded socket over without a "connection" event: keep both ends, so close() can end them.
    const onward = connect(target, () => {
      const lines = [`${incoming.method} ${incoming.url} HTTP/1.1`];
      for (let at = 0; at < incoming.rawHeaders.length; at += 2)
        lines.push(`${incoming.rawHeaders[at]}: ${incoming.rawHeaders[at + 1]}`);
      onward.write(`${lines.join("\r\n")}\r\n\r\n`);
      onward.write(head);
      onward.pipe(socket).pipe(onward);
    });
    for (const end of [socket as Socket, onward]) {
      sockets.add(end);
      end.on("close", () => sockets.delete(end));
    }
    for (const [side, other] of [
      [onward, socket],
      [socket, onward],
    ])
      for (const end of ["error", "close"]) side.on(end, () => other.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
