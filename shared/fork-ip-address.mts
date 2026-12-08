// fork: which IP addresses are public, in ONE place (issue #82, part 2, security round 3). Two callers must agree: the site-icon fetch
// (`server/site-icons.mts`) and the OAuth probe (`server/fork-mcp-oauth-probe.mts`). The mistake this exists to stop: `new URL` writes
// `[::ffff:169.254.169.254]` as `::ffff:a9fe:a9fe`, which a check of the dotted form never sees. Every IPv6 form that carries an IPv4
// address inside it (IPv4-mapped, IPv4-compatible `::x:y`, SIIT, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) is read as that IPv4 address
// and judged as such, in the dotted and the hex spelling alike.
import net from "node:net";

/** The eight 16-bit groups of an IPv6 address (`::`, a dotted tail and any case understood), or null when it isn't one. */
export function ipv6Groups(address: string): number[] | null {
  const text = address
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .split("%")[0]!;
  if (!net.isIPv6(text)) return null;
  let body = text;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(body);
  if (dotted) {
    const parts = dotted[1]!.split(".").map(Number);
    body =
      body.slice(0, -dotted[1]!.length) +
      ((parts[0]! << 8) | parts[1]!).toString(16) +
      ":" +
      ((parts[2]! << 8) | parts[3]!).toString(16);
  }
  const [head, tail, extra] = body.split("::");
  if (extra !== undefined) return null;
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right].map((group) =>
    Number.parseInt(group, 16),
  );
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff)
    ? groups
    : null;
}

const dotted = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

/** The IPv4 address an IPv6 one carries inside it, or null when it carries none. */
export function embeddedIPv4(address: string): string | null {
  const g = ipv6Groups(address);
  if (!g) return null;
  const zeros = (from: number, to: number) => g.slice(from, to).every((group) => group === 0);
  if (zeros(0, 5) && g[5] === 0xffff) return dotted(g[6]!, g[7]!); // ::ffff:x:y, IPv4-mapped
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return dotted(g[6]!, g[7]!); // ::ffff:0:x:y, SIIT
  if (zeros(0, 6) && !(g[6] === 0 && g[7]! <= 1)) return dotted(g[6]!, g[7]!); // ::x:y, IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return dotted(g[6]!, g[7]!); // 64:ff9b::/96, NAT64
  if (g[0] === 0x2002) return dotted(g[1]!, g[2]!); // 2002::/16, 6to4
  return null;
}

const v4 = (address: string) => address.split(".").map(Number) as [number, number, number, number];

/** Whether an address is one a public service could live at: not private, loopback, link-local, shared, reserved or multicast. */
export function isPublicAddress(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, "");
  if (net.isIPv4(text)) {
    const [a, b, c] = v4(text);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  const g = ipv6Groups(text);
  if (!g) return false;
  const inside = embeddedIPv4(text);
  if (inside) return isPublicAddress(inside);
  const first = g[0]!;
  const nothing = g.every((group) => group === 0);
  const loopback = g.slice(0, 7).every((group) => group === 0) && g[7] === 1;
  return !(
    nothing ||
    loopback ||
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    (first === 0x64 && g[1] === 0xff9b) || // 64:ff9b:1::/48 and the rest of NAT64 that carries no IPv4
    (first === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) || // Teredo, documentation
    (first === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) // 100::/64 discard
  );
}

/** Whether an address is loopback (127/8, ::1, and either inside an IPv6 spelling). */
export function isLoopbackAddress(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, "");
  if (net.isIPv4(text)) return v4(text)[0] === 127;
  const g = ipv6Groups(text);
  if (!g) return false;
  const inside = embeddedIPv4(text);
  if (inside) return isLoopbackAddress(inside);
  return g.slice(0, 7).every((group) => group === 0) && g[7] === 1;
}

/** Link-local, cloud metadata and the unspecified address: never a place to send a request, even when the person typed it. */
export function isLinkLocalOrMetadata(address: string): boolean {
  const text = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(text)) {
    const [a, b] = v4(text);
    return a === 0 || (a === 169 && b === 254);
  }
  const g = ipv6Groups(text);
  if (!g) return false;
  const inside = embeddedIPv4(text);
  if (inside) return isLinkLocalOrMetadata(inside);
  return (
    g.every((group) => group === 0) ||
    (g[0]! & 0xffc0) === 0xfe80 ||
    // AWS's IPv6 metadata address
    (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((group) => group === 0) && g[7] === 0x254)
  );
}

/** Host names that are the metadata service by name. */
export const isMetadataHost = (host: string) =>
  /^(metadata\.google\.internal|metadata|instance-data(\.ec2\.internal)?)\.?$/i.test(host);
