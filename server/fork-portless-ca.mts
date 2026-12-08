// fork: trusting the proxy's CA, and running anything as root, without root ever running a file the person's programs can change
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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
export type CaInfo = { fingerprint: string };

/**
 * The CA the proxy made, checked before anything trusts it. Throws a plain sentence when it isn't what portless makes: one
 * certificate, a CA, self-signed, named as portless names it, in date, and the issuer of the proxy's own certificate when given.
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
  return { fingerprint: ca.fingerprint256 };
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
 * a name constraint, `localhost` and `*.localhost` only, that clients enforce. Returns false, touching nothing, when a CA is there.
 * portless keeps a CA that is valid and strong, so its own certificates are then signed by this one.
 */
export function createConstrainedCa(
  stateDir: string,
  { openssl = systemTool("openssl") }: { openssl?: string | null } = {},
): boolean {
  if (existsSync(path.join(stateDir, "ca.pem")) || existsSync(path.join(stateDir, "ca-key.pem"))) return false;
  if (!openssl) throw new Error("openssl isn't installed, and the certificate can't be made without it");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const key = path.join(stateDir, "ca-key.pem");
  const cert = path.join(stateDir, "ca.pem");
  const config = path.join(stateDir, `ca-req-${process.pid}.cnf`);
  const run = (args: string[]) =>
    execFileSync(openssl, args, { env: { ...SAFE_ENV }, stdio: ["ignore", "ignore", "pipe"] });
  const before = process.umask(0o077);
  try {
    run(["ecparam", "-genkey", "-name", "prime256v1", "-noout", "-out", key]);
    writeFileSync(config, `[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = ${CA_COMMON_NAME}\n`);
    run([
      "req",
      "-new",
      "-x509",
      "-sha256",
      "-key",
      key,
      "-out",
      cert,
      "-days",
      "3650",
      "-config",
      config,
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
      "-addext",
      "subjectKeyIdentifier=hash",
      "-addext",
      "authorityKeyIdentifier=keyid:always",
      "-addext",
      "nameConstraints=critical,permitted;DNS:localhost,permitted;DNS:.localhost",
    ]);
  } catch (error) {
    rmSync(key, { force: true });
    rmSync(cert, { force: true });
    throw error;
  } finally {
    process.umask(before);
    rmSync(config, { force: true });
  }
  chmodSync(key, 0o600);
  chmodSync(cert, 0o644);
  return true;
}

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
  fingerprint,
  pem,
  exec,
}: {
  home: string;
  fingerprint?: string;
  pem: string;
  exec: (command: string, args: string[]) => Promise<unknown>;
}) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-ca-"));
  try {
    const file = path.join(dir, "ca.crt");
    writeFileSync(file, pem, { mode: 0o600 });
    await exec("/usr/bin/security", ["remove-trusted-cert", file]).catch(() => {});
    await exec("/usr/bin/security", ["delete-certificate", "-c", CA_COMMON_NAME, loginKeychain(home)]).catch(() => {});
    void fingerprint;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
