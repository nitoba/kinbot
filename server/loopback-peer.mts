// (#173) Who is on the other end of a loopback connection, as the kernel says: not what the request claims. While bots are
// isolated a bot's process can reach the loopback and name any client in `X-Forwarded-For`, so the sign-in limit used to put
// every loopback request in one bucket, and a bot could use it up for a browser coming through a tunnel. A proxy a bot can't
// be is told apart here: one that runs as another user (`tailscaled` runs as root), or the `cloudflared` this gateway
// started itself. Bots run as the person's own user and aren't this gateway's children. Linux only; elsewhere, null.
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { isIPv4, isIPv6, type Socket } from "node:net";
import { endianness } from "node:os";

type Peer = { uid: number; inode: string };

/** `/proc/net/tcp` state 01: an open connection. A closed one (TIME_WAIT and the rest) has no owner, and says uid 0. */
const ESTABLISHED = "01";

/** The bytes of an address as written in `/proc/net/tcp{,6}`: 32-bit words in the machine's own byte order. */
function procBytes(hex: string, littleEndian: boolean): number[] | null {
  if (!/^[0-9A-Fa-f]+$/.test(hex) || hex.length % 8) return null;
  const bytes: number[] = [];
  for (let at = 0; at < hex.length; at += 8) {
    const word = [0, 2, 4, 6].map((i) => Number.parseInt(hex.slice(at + i, at + i + 2), 16));
    bytes.push(...(littleEndian ? word.toReversed() : word));
  }
  return bytes;
}

const groups = (part: string | undefined) => (part ? part.split(":") : []);

/** The bytes of a textual address (`127.0.0.1`, `::1`, `::ffff:127.0.0.2`). */
function textBytes(address: string): number[] | null {
  if (isIPv4(address)) return address.split(".").map(Number);
  if (!isIPv6(address)) return null;
  let text = address.replace(/%.*$/, "");
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (v4) {
    const [a, b, c, d] = v4.split(".").map(Number) as [number, number, number, number];
    text = `${text.slice(0, -v4.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const missing = 8 - groups(head).length - groups(tail).length;
  const all = [...groups(head), ...(tail !== undefined ? Array(missing).fill("0") : []), ...groups(tail)];
  if (all.length !== 8) return null;
  return all.flatMap((group) => {
    const value = Number.parseInt(group, 16);
    return [value >> 8, value & 0xff];
  });
}

/** One address, the same however it was written: an IPv4-mapped IPv6 address is its IPv4 one. */
function sameForm(bytes: number[] | null): string | null {
  if (!bytes) return null;
  const mapped =
    bytes.length === 16 && bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255;
  return (mapped ? bytes.slice(12) : bytes).join(".");
}

/** `0100007F:1F90` as `127.0.0.1` and 8080. */
function endOf(field: string, littleEndian: boolean) {
  const [hex = "", port = ""] = field.split(":");
  return { address: sameForm(procBytes(hex, littleEndian)), port: Number.parseInt(port, 16) };
}

export type Connection = { peerAddress: string; peerPort: number; localAddress: string; localPort: number };

/**
 * The client's side of a connection to us: the open socket whose own end is the peer's address and port and whose other end
 * is ours, the whole four. A closed socket (state other than 01) or one with no inode is never it: a bot that closes a
 * connection from one address and opens the next from another, on the same port, leaves a TIME_WAIT line with uid 0.
 */
export function findPeer(
  tables: string[],
  { peerAddress, peerPort, localAddress, localPort }: Connection,
  littleEndian = endianness() === "LE",
): Peer | null {
  const peer = sameForm(textBytes(peerAddress));
  const local = sameForm(textBytes(localAddress));
  if (!peer || !local) return null;
  for (const table of tables)
    for (const line of table.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10 || fields[3] !== ESTABLISHED || fields[9] === "0") continue;
      const own = endOf(fields[1]!, littleEndian);
      const other = endOf(fields[2]!, littleEndian);
      if (own.port === peerPort && own.address === peer && other.port === localPort && other.address === local)
        return { uid: Number(fields[7]), inode: fields[9]! };
    }
  return null;
}

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** The `cloudflared` processes this gateway started (remote-access.mts `startQuickTunnel`), while they run. */
const ownProxies = new Set<number>();

/** Notes that this process started a proxy as `pid`; what it returns forgets it, when the proxy exits. */
export function keepProxy(pid: number): () => void {
  ownProxies.add(pid);
  return () => void ownProxies.delete(pid);
}

/** Whether one of `pids`, a child of `self`, holds the socket `inode`. Reads only those processes' own folders. */
function ownProxyHolds(inode: string, pids: Iterable<number>, procRoot: string, self: number): boolean {
  const wanted = `socket:[${inode}]`;
  for (const pid of pids) {
    // A pid that was let go and taken by another process isn't ours any more: ours are our children.
    if (!new RegExp(`^PPid:\\s*${self}$`, "m").test(read(`${procRoot}/${pid}/status`))) continue;
    try {
      for (const fd of readdirSync(`${procRoot}/${pid}/fd`))
        if (readlinkSync(`${procRoot}/${pid}/fd/${fd}`) === wanted) return true;
    } catch {}
  }
  return false;
}

export type PeerCheck = (socket: Socket) => boolean;

/**
 * Whether the loopback client on `socket` is a proxy no bot can be, so the client it names may be believed. Asked once per
 * connection. Anything that can't be told (not Linux, `/proc` unreadable) is not one. A client running as this user is
 * looked up in the proxies this gateway started only, and only while one runs: never a walk over every process.
 */
export function createPeerCheck({
  procRoot = "/proc",
  uid = process.getuid?.(),
  self = process.pid,
  proxies = () => ownProxies,
  littleEndian = endianness() === "LE",
}: {
  procRoot?: string;
  uid?: number;
  self?: number;
  proxies?: () => ReadonlySet<number>;
  littleEndian?: boolean;
} = {}): PeerCheck {
  const known = new WeakMap<Socket, boolean>();
  return (socket) => {
    const cached = known.get(socket);
    if (cached !== undefined) return cached;
    let trusted = false;
    const { remoteAddress, remotePort, localAddress, localPort } = socket;
    if (uid !== undefined && remoteAddress && remotePort && localAddress && localPort) {
      const peer = findPeer(
        [read(`${procRoot}/net/tcp`), read(`${procRoot}/net/tcp6`)],
        { peerAddress: remoteAddress, peerPort: remotePort, localAddress, localPort },
        littleEndian,
      );
      const running = proxies();
      trusted =
        !!peer && (peer.uid !== uid || (running.size > 0 && ownProxyHolds(peer.inode, running, procRoot, self)));
    }
    known.set(socket, trusted);
    return trusted;
  };
}
