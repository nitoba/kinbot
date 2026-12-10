// (#173) Who is on the other end of a loopback connection, as the kernel says: not what the request claims. While bots are
// isolated a bot's process can reach the loopback and name any client in `X-Forwarded-For`, so the sign-in limit used to put
// every loopback request in one bucket, and a bot could use it up for a browser coming through a tunnel. A proxy a bot can't
// be is told apart here: one that runs as another user (`tailscaled` runs as root), or the `cloudflared` this gateway
// started itself. Bots run as the person's own user and aren't this gateway's children. Linux only; elsewhere, null.
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import type { Socket } from "node:net";

type Peer = { uid: number; inode: string };

/** The port of a `/proc/net/tcp` address (`0100007F:1F90`). */
const portOf = (address: string) => Number.parseInt(address.split(":")[1] ?? "", 16);

/** The socket whose own end is `peerPort` and whose other end is `localPort`: the client's side of a connection to us. */
export function findPeer(tables: string[], peerPort: number, localPort: number): Peer | null {
  for (const table of tables)
    for (const line of table.split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10) continue;
      if (portOf(fields[1]!) === peerPort && portOf(fields[2]!) === localPort)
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

/** Whether a `cloudflared` this process started holds the socket `inode`. */
function ownCloudflaredHolds(inode: string, procRoot: string, self: number): boolean {
  const wanted = `socket:[${inode}]`;
  for (const pid of readdirSync(procRoot).filter((name) => /^\d+$/.test(name))) {
    const status = read(`${procRoot}/${pid}/status`);
    if (!new RegExp(`^PPid:\\s*${self}$`, "m").test(status) || !/^Name:\s*cloudflared$/m.test(status)) continue;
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
 * connection. Anything that can't be told (not Linux, `/proc` unreadable) is not one.
 */
export function createPeerCheck({
  procRoot = "/proc",
  uid = process.getuid?.(),
  self = process.pid,
}: { procRoot?: string; uid?: number; self?: number } = {}): PeerCheck {
  const known = new WeakMap<Socket, boolean>();
  return (socket) => {
    const cached = known.get(socket);
    if (cached !== undefined) return cached;
    let trusted = false;
    if (uid !== undefined && socket.remotePort && socket.localPort) {
      const peer = findPeer(
        [read(`${procRoot}/net/tcp`), read(`${procRoot}/net/tcp6`)],
        socket.remotePort,
        socket.localPort,
      );
      trusted = !!peer && (peer.uid !== uid || ownCloudflaredHolds(peer.inode, procRoot, self));
    }
    known.set(socket, trusted);
    return trusted;
  };
}
