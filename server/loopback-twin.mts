// (#245) `localhost` and `*.localhost` are two addresses, 127.0.0.1 and [::1], and a browser may pick either. Were Kinbot on
// only one, a bot could listen on the other with the same port, and to the browser its page would be Kinbot's own: same
// cookie, same localStorage. So whoever listens on one holds the other too, and serves the same thing on both.
import http, { type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { PRODUCT_NAME } from "../shared/brand.mts";

/** held: ours. taken: another program has it. absent: this computer has no such address, or nobody needs it held. */
export type TwinState = "held" | "taken" | "absent";

/** The loopback address `localhost` also means, when the app listens on `host`; null when there is none left to hold. */
export function twinOf(host: string): "127.0.0.1" | "::1" | null {
  if (["127.0.0.1", "0.0.0.0", "localhost"].includes(host)) return "::1";
  return host === "::1" ? "127.0.0.1" : null; // `::` is both already; any other address isn't what `localhost` means
}

function hasAddress(address: string) {
  try {
    return Object.values(networkInterfaces()).some((list) => list?.some((one) => one.address === address));
  } catch {
    return true; // can't tell: what the bind said stands
  }
}

/** Whether the other address can still be held on this port: a new profile picks one where it can. */
export async function twinFree(host: string, port: number) {
  const address = twinOf(host);
  if (!address) return true;
  const probe = http.createServer();
  const bound = await new Promise<boolean>((resolve) => {
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: address }, () => resolve(true));
  });
  if (bound) await new Promise((resolve) => probe.close(resolve));
  return bound || !hasAddress(address);
}

/** Hold the other loopback address for `server`, already listening on `port`, and keep trying while it isn't ours. */
export async function holdTwin(
  server: Server,
  {
    host,
    port,
    onChange = () => {},
    retryMs = 30_000,
    present = hasAddress,
  }: {
    host: string;
    port: number;
    onChange?: (state: TwinState, address: string) => void;
    retryMs?: number;
    present?: (address: string) => boolean;
  },
) {
  const address = twinOf(host);
  let state: TwinState = "absent";
  let twin: Server | null = null;
  let closed = false;
  const become = (next: TwinState) => {
    if (next === state || !address) return;
    state = next;
    onChange(next, address);
  };
  async function attempt() {
    if (!address || twin || closed) return;
    const listener = http.createServer((req, res) => server.emit("request", req, res));
    listener.on("upgrade", (req, socket, head) => server.emit("upgrade", req, socket, head));
    const bound = await new Promise<boolean>((resolve) => {
      listener.once("error", () => resolve(false));
      listener.listen({ port, host: address }, () => resolve(true));
    });
    if (closed) return void listener.close();
    // Why it failed is not in the error's code: Bun says EADDRINUSE for an address the computer doesn't have.
    if (!bound) return become(present(address) ? "taken" : "absent");
    twin = listener;
    listener.on("error", () => {});
    become("held");
  }
  await attempt();
  const timer = address ? setInterval(() => void attempt(), retryMs) : null;
  timer?.unref();
  return {
    state: () => state,
    close() {
      closed = true;
      if (timer) clearInterval(timer);
      twin?.close();
      twin?.closeAllConnections();
    },
  };
}

const shown = (address: string) => (address.includes(":") ? `[${address}]` : address);

/** The two addresses as a person types them: the one another program has, and Kinbot's own. */
export function twinNames(host: string) {
  const other = twinOf(host) ?? "::1";
  return { other: shown(other), own: other === "127.0.0.1" ? "[::1]" : "127.0.0.1" };
}

/** What to say, in the log and `kinbot doctor`, when another program has the other address. `profile`: which one's. */
export function localhostTakenMessage(port: number, host: string, profile?: string | null): string {
  const { other, own } = twinNames(host);
  const name = profile ? `the profile ${profile}` : PRODUCT_NAME;
  // A profile opens by its name only, so there is no other address to send the person to.
  const until = profile ? "don't open that profile" : `open ${PRODUCT_NAME} at http://${own}:${port}`;
  return `Another program is using port ${port} of ${other}, so an address ending in "localhost" may open it instead of ${name}, with your sign-in. Close that program: ${PRODUCT_NAME} takes the port within half a minute. Until then, ${until}.`;
}

/** Whether the browser got here by a name that the other address answers to too, straight to this port (no proxy's name). */
export function viaLocalhost(hostHeader: string | undefined, port: number) {
  try {
    const url = new URL(`http://${hostHeader ?? ""}`);
    return url.port === String(port) && /(^|\.)localhost\.?$/.test(url.hostname);
  } catch {
    return false;
  }
}
