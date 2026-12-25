// Trusting the proxy's CA, and running anything as root, without root ever running a file the person's programs can change
// (issue #88, security review of #114).
//
// portless's own `trust` re-runs itself under sudo as `sudo <bun> <its own script> trust`, so root would execute a file in the
// person's home. Kinbot never calls it. It does the one thing `trust` does with fixed commands instead:
//   1. read the CA the proxy made (`~/.portless/ca.pem`) and CHECK it (a single self-signed CA certificate named like portless's,
//      still valid, and, when the proxy's own certificate is there, the one that signed it);
//   2. hand root those verified bytes on stdin, to a root-owned program with a fixed path: `tee` into the system's anchors folder,
//      then the system's own update program. No argument names a path under the person's home, no file of theirs is read by root.
// `assertElevatedArgv` enforces it for every command that goes through `sudo`, and `sudo -k` ends the session.
// A CA that Kinbot creates itself (no proxy ran before) gets a name constraint: it may sign `localhost` and `*.localhost` only, so a
// copy of its key is useless against any other site. A proxy that already runs keeps the CA it has, as it is.
import { execFileSync, spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Where the system's own programs are: the only places a command run as root, or a tool Kinbot trusts, comes from. */
export const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] as const;
/** The environment of anything that may ask for a password: nothing of the person's, and a PATH of system folders. */
export const SAFE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" } as const;
/** What root may name on a command line: absolute paths under these, nothing else. */
const ROOT_PREFIXES = ["/usr/", "/bin/", "/sbin/", "/etc/", "/proc/"];

/** The first of `name` in the system's folders, or null. Never PATH: a bot can put a `sudo` or a `tee` there. */
export function systemTool(name: string, exists: (file: string) => boolean = existsSync): string | null {
  for (const dir of SYSTEM_DIRS) if (exists(path.join(dir, name))) return path.join(dir, name);
  return null;
}

/** Throws when a command that will run as root names a path outside the system's folders (or isn't an absolute program). */
export function assertElevatedArgv(argv: readonly string[]): void {
  if (!argv.length || !path.isAbsolute(argv[0]))
    throw new Error(`refusing to run ${argv[0] ?? "nothing"} as root: not an absolute path`);
  for (const arg of argv)
    if (path.isAbsolute(arg) && !ROOT_PREFIXES.some((prefix) => arg.startsWith(prefix)))
      throw new Error(`refusing to run ${argv[0]} as root: ${arg} is not in a system folder`);
  if (argv.some((arg) => arg.includes("..") || arg.includes("\0")))
    throw new Error("refusing a root command with a relative part in it");
}

/** The one place the person's password is asked, and where every root command goes. */
export type Elevate = {
  /** `sudo -v`: asks for the password once (needs a terminal). False when it was refused or couldn't be asked. */
  ask: () => Promise<boolean>;
  /** `sudo -n -- <argv>` with `input` on stdin. Rejects with what the command said. Never asks for a password. */
  run: (argv: readonly string[], input?: string) => Promise<void>;
  /** `sudo -k`: forgets the password, so nothing that runs later is root. */
  drop: () => Promise<void>;
};

export function createElevate({ sudo = "/usr/bin/sudo" }: { sudo?: string } = {}): Elevate {
  const go = (args: string[], { input, inherit }: { input?: string; inherit?: boolean } = {}) =>
    new Promise<{ status: number | null; error: string }>((resolve) => {
      let child;
      try {
        child = spawn(sudo, args, {
          env: { ...SAFE_ENV },
          stdio: inherit ? "inherit" : [input === undefined ? "ignore" : "pipe", "ignore", "pipe"],
        });
      } catch (error) {
        return resolve({ status: null, error: String(error) });
      }
      let stderr = "";
      child.stderr?.on("data", (data) => (stderr += data));
      child.on("error", (error) => resolve({ status: null, error: error.message }));
      child.on("close", (status) => resolve({ status, error: stderr.trim().slice(-400) }));
      child.stdin?.on("error", () => {}); // sudo refused before it read it: its exit status says so
      if (input !== undefined) child.stdin?.end(input);
    });
  return {
    ask: async () => (await go(["-v"], { inherit: true })).status === 0,
    run: async (argv, input) => {
      assertElevatedArgv(argv);
      const done = await go(["-n", "--", ...argv], { input });
      if (done.status !== 0) throw new Error(done.error || `${path.basename(argv[0])} failed`);
    },
    drop: async () => void (await go(["-k"])),
  };
}

// ---------- checking the CA ----------

export const CA_COMMON_NAME = "portless Local CA";
export type CaInfo = {
  fingerprint: string;
  /** The CA may only sign `localhost`, `*.localhost` and loopback addresses, by a critical name constraint (see `nameConstrained`). */
  constrained: boolean;
  /** Its extended key usage is `serverAuth` and nothing else: it can't sign S/MIME or client-authentication certificates. */
  serverAuthOnly: boolean;
};

// ---------- the name constraint, read from the certificate itself ----------

type Tlv = { tag: number; start: number; end: number };
/** One DER element at `at`: its tag and where its content starts and ends. Null when the bytes don't hold a whole one. */
function tlv(buf: Buffer, at: number): Tlv | null {
  if (at + 2 > buf.length) return null;
  const tag = buf[at];
  let len = buf[at + 1];
  let start = at + 2;
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count < 1 || count > 3 || start + count > buf.length) return null;
    len = 0;
    for (let i = 0; i < count; i++) len = (len << 8) | buf[start + i];
    start += count;
  }
  return start + len <= buf.length ? { tag, start, end: start + len } : null;
}
const children = (buf: Buffer, parent: Tlv): Tlv[] => {
  const out: Tlv[] = [];
  for (let at = parent.start; at < parent.end;) {
    const item = tlv(buf, at);
    if (!item) return [];
    out.push(item);
    at = item.end;
  }
  return out;
};

/** nameConstraints, 2.5.29.30, as the content of an OBJECT IDENTIFIER. */
const NAME_CONSTRAINTS_OID = Buffer.from([0x55, 0x1d, 0x1e]);

export type CertExtension = { oid: string; critical: boolean; value: Buffer };

/**
 * The extensions of a certificate, read by walking its structure: `Certificate` -> `tbsCertificate` -> `[3] extensions` -> each
 * `Extension` (OID, optional critical flag, OCTET STRING). Never by looking for bytes: a private extension may CONTAIN the bytes of
 * a name constraint and is still not one. Null when the certificate doesn't have that shape.
 */
export function certExtensions(der: Buffer): CertExtension[] | null {
  const cert = tlv(der, 0);
  if (!cert || cert.tag !== 0x30 || cert.end !== der.length) return null;
  const tbs = children(der, cert)[0];
  if (!tbs || tbs.tag !== 0x30) return null;
  const explicit = children(der, tbs).find((part) => part.tag === 0xa3);
  if (!explicit) return [];
  const list = tlv(der, explicit.start);
  if (!list || list.tag !== 0x30) return null;
  const out: CertExtension[] = [];
  for (const ext of children(der, list)) {
    const parts = children(der, ext);
    const [oid, second, third] = parts;
    if (ext.tag !== 0x30 || !oid || oid.tag !== 0x06) return null;
    const flag = second?.tag === 0x01 ? second : null;
    const octets = flag ? third : second;
    if (!octets || octets.tag !== 0x04 || parts.length !== (flag ? 3 : 2)) return null;
    out.push({
      oid: der.subarray(oid.start, oid.end).toString("hex"),
      critical: flag ? der[flag.start] !== 0 : false,
      value: der.subarray(octets.start, octets.end),
    });
  }
  return out;
}

/**
 * Whether the certificate carries a CRITICAL name constraint whose permitted names are only `localhost`, names under `.localhost`,
 * loopback addresses (127.0.0.0/8, ::1) and e-mail addresses and URIs on those hosts, with every one of those four types constrained: a CA like that can't sign for any other site, so a copy of its key
 * is no use against one. The extension is found by walking the certificate (`certExtensions`) and comparing each OID, a certificate
 * with the same extension twice is refused, and the subtrees are read from the DER, not from text. Kinbot never TRUSTS a CA on this
 * alone (only on the fingerprint it recorded when it made one); this is what `doctor` and the tests report.
 */
export function nameConstrained(cert: X509Certificate): boolean {
  const der = cert.raw;
  const extensions = certExtensions(der);
  if (!extensions) return false;
  const oids = extensions.map((ext) => ext.oid);
  if (new Set(oids).size !== oids.length) return false;
  const ext = extensions.find((e) => e.oid === NAME_CONSTRAINTS_OID.toString("hex"));
  if (!ext || !ext.critical) return false;
  const seq = tlv(ext.value, 0);
  if (!seq || seq.tag !== 0x30 || seq.end !== ext.value.length) return false;
  // Only permitted subtrees ([0]); an excluded list ([1]) alone doesn't limit anything.
  const permitted = children(ext.value, seq).find((part) => part.tag === 0xa0);
  if (!permitted) return false;
  const subtrees = children(ext.value, permitted);
  if (!subtrees.length) return false;
  let dns = 0;
  let ip = 0;
  let email = 0;
  let uri = 0;
  const hosts = ["localhost", ".localhost"];
  for (const subtree of subtrees) {
    const name = children(ext.value, subtree)[0];
    if (!name) return false;
    const value = ext.value.subarray(name.start, name.end);
    if (name.tag === 0x82) {
      dns++;
      if (!hosts.includes(value.toString("latin1"))) return false;
    } else if (name.tag === 0x87) {
      ip++;
      if (!loopbackSubtree(value)) return false;
    } else if (name.tag === 0x81) {
      email++;
      if (!hosts.includes(value.toString("latin1"))) return false;
    } else if (name.tag === 0x86) {
      uri++;
      if (!hosts.includes(value.toString("latin1"))) return false;
    } else return false;
  }
  // A name type with no constraint at all is unrestricted: DNS and IP are what TLS servers use, but e-mail and URI must not be left
  // open either (a CA that can sign any e-mail address is a S/MIME CA).
  return dns > 0 && ip > 0 && email > 0 && uri > 0;
}

/** serverAuth, 1.3.6.1.5.5.7.3.1, as the content of an OBJECT IDENTIFIER. */
const SERVER_AUTH_OID = "2b06010505070301";

/** Whether the extended key usage extension is there, and lists serverAuth and nothing else. */
function serverAuthOnly(extensions: CertExtension[]): boolean {
  const eku = extensions.filter((e) => e.oid === "551d25");
  if (eku.length !== 1) return false;
  const seq = tlv(eku[0].value, 0);
  if (!seq || seq.tag !== 0x30 || seq.end !== eku[0].value.length) return false;
  const oids = children(eku[0].value, seq);
  return (
    oids.length === 1 &&
    oids[0].tag === 0x06 &&
    eku[0].value.subarray(oids[0].start, oids[0].end).toString("hex") === SERVER_AUTH_OID
  );
}

/** Whether `mask` is a prefix mask: ones, then zeros, never a zero before a one. */
const contiguousMask = (mask: Buffer): boolean => {
  let seenZero = false;
  for (const byte of mask) {
    for (let bit = 7; bit >= 0; bit--) {
      const one = (byte >> bit) & 1;
      if (one && seenZero) return false;
      if (!one) seenZero = true;
    }
  }
  return true;
};

/** An iPAddress subtree (address, then a prefix mask) that lies inside 127.0.0.0/8 or is exactly ::1. */
function loopbackSubtree(value: Buffer): boolean {
  if (value.length === 8) {
    const [a, mask] = [value.subarray(0, 4), value.subarray(4)];
    return a[0] === 127 && mask[0] === 0xff && contiguousMask(mask);
  }
  if (value.length === 32) {
    const [a, mask] = [value.subarray(0, 16), value.subarray(16)];
    return a.subarray(0, 15).every((b) => b === 0) && a[15] === 1 && mask.every((b) => b === 0xff);
  }
  return false;
}

/**
 * The CA the proxy made, checked before anything trusts it. Throws a plain sentence when it isn't what portless makes: one
 * certificate, a CA, self-signed, named as portless names its own, in date, and the issuer of the proxy's own certificate when given.
 * It also says whether the CA carries the name constraint Kinbot's own CA does (`constrained`).
 */
export function verifyCa(
  pem: string,
  { serverPem, now = new Date() }: { serverPem?: string; now?: Date } = {},
): CaInfo {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----/g) ?? [];
  if (pem.length > 8192 || blocks.length !== 1) throw new Error("the CA file isn't a single certificate");
  let ca: X509Certificate;
  try {
    ca = new X509Certificate(pem);
  } catch {
    throw new Error("the CA file isn't a certificate");
  }
  if (!ca.ca) throw new Error("the certificate isn't a certificate authority");
  if (!ca.verify(ca.publicKey)) throw new Error("the CA isn't self-signed");
  if (!new RegExp(`^CN=${CA_COMMON_NAME}$`, "m").test(ca.subject))
    throw new Error("the CA isn't named as portless names its own");
  if (now < new Date(ca.validFrom) || now > new Date(ca.validTo)) throw new Error("the CA is out of date");
  if (serverPem !== undefined) {
    let server: X509Certificate;
    try {
      server = new X509Certificate(serverPem);
    } catch {
      throw new Error("the proxy's certificate isn't a certificate");
    }
    if (!server.verify(ca.publicKey)) throw new Error("the proxy's certificate wasn't made by this CA");
  }
  const extensions = certExtensions(ca.raw);
  return {
    fingerprint: ca.fingerprint256,
    constrained: nameConstrained(ca),
    serverAuthOnly: extensions ? serverAuthOnly(extensions) : false,
  };
}

/**
 * Throws when `dir` can't be trusted to hold the proxy's secrets or the program its service runs: a link (a bot could aim it
 * anywhere), not a folder, owned by someone else, or open to group and others. A folder that isn't there yet is fine.
 */
export function assertOwnDir(dir: string, uid: number | undefined = process.getuid?.()): void {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (stat.isSymbolicLink())
    throw new Error(`${dir} is a link, so it can't be trusted (a bot could have pointed it anywhere)`);
  if (!stat.isDirectory()) throw new Error(`${dir} isn't a folder`);
  if (uid !== undefined && stat.uid !== uid) throw new Error(`${dir} belongs to another user`);
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0)
    throw new Error(`${dir} can be written by other users`);
}

/** The CA and the proxy's certificate in a portless state folder, checked. Throws when the CA isn't one portless made. */
export function readVerifiedCa(stateDir: string): { pem: string; info: CaInfo } {
  const read = (name: string) => {
    try {
      return readFileSync(path.join(stateDir, name), "utf8");
    } catch {
      return undefined;
    }
  };
  const pem = read("ca.pem");
  if (pem === undefined) throw new Error("the proxy hasn't made its certificate yet");
  return { pem, info: verifyCa(pem, { serverPem: read("server.pem") }) };
}

/**
 * Makes the CA for a portless state folder that has none: the same one portless makes (P-256, `portless Local CA`, ten years), plus
 * a name constraint (`localhost`, `*.localhost`, loopback addresses, and e-mail and URIs on those hosts only) and `serverAuth` as its
 * only key usage. Returns the certificate's bytes and its fingerprint, or null, touching nothing, when a CA is already there.
 *
 * The certificate and its key are made IN MEMORY: openssl writes them to Kinbot's pipes, never to the folder, so the bytes whose
 * fingerprint is recorded (and that root will be handed) are the bytes openssl made, whatever happens to the folder afterwards. Only
 * then are the files created there, exclusively (a file that appeared meanwhile is not overwritten, and fails the setup). portless
 * keeps a CA that is valid and strong, so its own certificates are then signed by this one.
 */
export function createConstrainedCa(
  stateDir: string,
  { openssl = systemTool("openssl") }: { openssl?: string | null } = {},
): { fingerprint: string; pem: string } | null {
  if (existsSync(path.join(stateDir, "ca.pem")) || existsSync(path.join(stateDir, "ca-key.pem"))) return null;
  if (!openssl) throw new Error("openssl isn't installed, and the certificate can't be made without it");
  // One openssl, key and certificate both on stdout (`-keyout - -out -`): the key is never written anywhere, and no pipe is read as a
  // file (`/dev/stdin` isn't openable when stdin is a socket, as Node makes it). The config is a minimal one of Kinbot's, not the
  // system's openssl.cnf (some add extensions of their own); openssl 1.1.1 refuses `-config /dev/null` ("unable to find
  // 'distinguished_name'"), so it names an empty one. It holds no secret, and what openssl makes is checked in memory below.
  // macOS's openssl is LibreSSL, which takes `-` for a file named "-" in the working folder and prints nothing: there it gets
  // /dev/stdout, which macOS opens on any pipe or socket (Linux can't open it on Node's socket, so `-` stays). openssl runs in
  // the folder removed below, so a file it writes by name never stays behind.
  const stdout = process.platform === "darwin" ? "/dev/stdout" : "-";
  const configDir = mkdtempSync(path.join(tmpdir(), "kinbot-ca-"));
  const config = path.join(configDir, "req.cnf");
  writeFileSync(config, "[req]\ndistinguished_name=dn\n[dn]\n", { mode: 0o600 });
  let output: string;
  try {
    output = execFileSync(
      openssl,
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        // OpenSSL names the curve by default; LibreSSL (macOS) writes its parameters out, which Bun and browsers refuse.
        "-pkeyopt",
        "ec_param_enc:named_curve",
        "-nodes",
        "-keyout",
        stdout,
        "-out",
        stdout,
        "-sha256",
        "-days",
        "3650",
        "-config",
        config,
        "-subj",
        `/CN=${CA_COMMON_NAME}`,
        "-addext",
        "basicConstraints=critical,CA:TRUE",
        "-addext",
        "keyUsage=critical,keyCertSign,cRLSign",
        "-addext",
        "subjectKeyIdentifier=hash",
        "-addext",
        "authorityKeyIdentifier=keyid:always",
        "-addext",
        "extendedKeyUsage=serverAuth",
        "-addext",
        `nameConstraints=critical,${NAME_CONSTRAINT_LIST}`,
      ],
      { cwd: configDir, env: { ...SAFE_ENV }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 20 },
    );
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
  const key = /-----BEGIN (?:EC |RSA )?PRIVATE KEY-----[\s\S]*?-----END (?:EC |RSA )?PRIVATE KEY-----\n/.exec(
    output,
  )?.[0];
  const pem = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----\n/.exec(output)?.[0];
  if (!key || !pem) throw new Error("openssl didn't give back a key and a certificate");
  const info = verifyCa(pem);
  if (!info.constrained || !info.serverAuthOnly)
    throw new Error("the certificate was made without its name constraint or its key usage");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const keyFile = path.join(stateDir, "ca-key.pem");
  const certFile = path.join(stateDir, "ca.pem");
  const written: string[] = [];
  try {
    // "wx": never over a file that is there. The key first, private from its first byte.
    writeFileSync(keyFile, key, { flag: "wx", mode: 0o600 });
    written.push(keyFile);
    writeFileSync(certFile, pem, { flag: "wx", mode: 0o644 });
    written.push(certFile);
  } catch (error) {
    for (const file of written) rmSync(file, { force: true });
    throw new Error(`a file appeared in ${stateDir} while the certificate was being made (${message(error)})`, {
      cause: error,
    });
  }
  return { fingerprint: info.fingerprint, pem };
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** What the CA Kinbot makes may sign: `localhost`, names under it, and the loopback addresses. */
const NAME_CONSTRAINT_LIST = [
  "permitted;DNS:localhost",
  "permitted;DNS:.localhost",
  "permitted;IP:127.0.0.0/255.0.0.0",
  "permitted;IP:0:0:0:0:0:0:0:1/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
  "permitted;email:localhost",
  "permitted;email:.localhost",
  "permitted;URI:localhost",
  "permitted;URI:.localhost",
].join(",");

// ---------- the system's trust store ----------

export type TrustStore = { kind: "linux"; file: string; update: string } | { kind: "mac"; keychain: string };

export const TRUST_FILE_NAME = "kinbot-portless-ca.crt";

/** Linux: where the system keeps CAs the administrator added, and the program that rebuilds its bundle. Null on a system we don't know. */
export function linuxTrustStore(exists: (file: string) => boolean = existsSync): TrustStore | null {
  const fedora = systemTool("update-ca-trust", exists);
  if (fedora) {
    for (const dir of ["/etc/pki/ca-trust/source/anchors", "/etc/ca-certificates/trust-source/anchors"])
      if (exists(dir)) return { kind: "linux", file: path.join(dir, TRUST_FILE_NAME), update: fedora };
  }
  const debian = systemTool("update-ca-certificates", exists);
  if (debian && exists("/usr/local/share/ca-certificates"))
    return { kind: "linux", file: path.join("/usr/local/share/ca-certificates", TRUST_FILE_NAME), update: debian };
  return null;
}

/** Adds the verified CA to the system's trusted ones: root gets the bytes on stdin and nothing that names the person's home. */
export async function installLinuxTrust({
  elevate,
  store,
  pem,
  tool = systemTool,
}: {
  elevate: Elevate;
  store: Extract<TrustStore, { kind: "linux" }>;
  pem: string;
  tool?: (name: string) => string | null;
}) {
  const tee = tool("tee");
  if (!tee) throw new Error("tee isn't in a system folder");
  await elevate.run([tee, store.file], pem);
  await elevate.run([store.update]);
}
/** Takes it out again, and rebuilds the bundle. */
export async function removeLinuxTrust({
  elevate,
  store,
  tool = systemTool,
}: {
  elevate: Elevate;
  store: Extract<TrustStore, { kind: "linux" }>;
  tool?: (name: string) => string | null;
}) {
  const rm = tool("rm");
  if (!rm) throw new Error("rm isn't in a system folder");
  await elevate.run([rm, "-f", store.file]);
  await elevate.run(store.update.endsWith("update-ca-certificates") ? [store.update, "--fresh"] : [store.update]);
}

/**
 * Chrome and Chromium on Linux read their own NSS database. When `certutil` is there and the database exists, the CA goes in too,
 * as the person (no root). Returns whether it did.
 */
export const NSS_NICKNAME = "Kinbot portless CA";
export async function addNss({
  home,
  pem,
  exec,
  tool = systemTool,
}: {
  home: string;
  pem: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
  tool?: (name: string) => string | null;
}): Promise<boolean> {
  const certutil = tool("certutil");
  const db = [path.join(home, ".pki", "nssdb"), path.join(home, ".local", "share", "pki", "nssdb")].find((dir) =>
    existsSync(dir),
  );
  if (!certutil || !db) return false;
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-ca-"));
  try {
    const file = path.join(dir, "ca.crt");
    writeFileSync(file, pem, { mode: 0o600 });
    await exec(certutil, ["-d", `sql:${db}`, "-A", "-t", "C,,", "-n", NSS_NICKNAME, "-i", file]);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export async function removeNss({
  home,
  exec,
  tool = systemTool,
}: {
  home: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
  tool?: (name: string) => string | null;
}) {
  const certutil = tool("certutil");
  if (!certutil) return;
  for (const db of [path.join(home, ".pki", "nssdb"), path.join(home, ".local", "share", "pki", "nssdb")])
    if (existsSync(db)) await exec(certutil, ["-d", `sql:${db}`, "-D", "-n", NSS_NICKNAME]).catch(() => {});
}

/** macOS: the CA is trusted for this user only (their login keychain, a system dialog asks), so no root is involved at all. */
export const loginKeychain = (home: string) => path.join(home, "Library", "Keychains", "login.keychain-db");
export async function installMacTrust({
  home,
  pem,
  exec,
}: {
  home: string;
  pem: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-ca-"));
  try {
    const file = path.join(dir, "ca.crt");
    writeFileSync(file, pem, { mode: 0o600 });
    await exec("/usr/bin/security", ["add-trusted-cert", "-r", "trustRoot", "-k", loginKeychain(home), file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export async function removeMacTrust({
  home,
  pem,
  exec,
}: {
  home: string;
  pem: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-ca-"));
  try {
    const file = path.join(dir, "ca.crt");
    writeFileSync(file, pem, { mode: 0o600 });
    await exec("/usr/bin/security", ["remove-trusted-cert", file]).catch(() => {});
    await exec("/usr/bin/security", ["delete-certificate", "-c", CA_COMMON_NAME, loginKeychain(home)]).catch(() => {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
