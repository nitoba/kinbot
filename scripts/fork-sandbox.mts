// fork: the fixture gateway's isolation on Linux when Node's --permission is not there (docs/design/BUN.md, slice 4).
// Bubblewrap gives the gateway a filesystem that holds only what the fixture allows; a seccomp filter built here gives
// it no way to create a process. Nothing in this file runs the gateway: it only builds the command that does.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const BWRAP_HELP =
  "Install bubblewrap (Fedora: `sudo dnf install bubblewrap`, Debian and Ubuntu: `sudo apt install bubblewrap`, " +
  "Arch: `sudo pacman -S bubblewrap`). Where it is installed but cannot start (`bwrap: setting up uid map: " +
  "Permission denied`), unprivileged user namespaces are off: Ubuntu 24.04 needs " +
  "`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`.";

// ---- seccomp: no new process ----------------------------------------------------------------------------------

// Classic BPF, as the kernel reads it (linux/filter.h, linux/seccomp.h, linux/audit.h).
const LD_ABS = 0x20; // BPF_LD | BPF_W | BPF_ABS
const JEQ = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const JSET = 0x45; // BPF_JMP | BPF_JSET | BPF_K
const RET = 0x06; // BPF_RET | BPF_K
const SECCOMP_RET_ALLOW = 0x7fff0000;
const SECCOMP_RET_KILL_PROCESS = 0x80000000;
const SECCOMP_RET_ERRNO = 0x00050000;
const EPERM = 1;
const ENOSYS = 38;
const OFFSET_NR = 0;
const OFFSET_ARCH = 4;
const OFFSET_ARG0_LOW = 16; // little endian: x86-64 and arm64
const CLONE_THREAD = 0x10000;
const X32_BIT = 0x40000000;

/** The syscalls that make a process, by architecture. `fork`/`vfork` do not exist on arm64. */
const ARCHES: Record<string, { audit: number; fork: number[]; clone: number; clone3: number; x32: boolean }> = {
  x64: { audit: 0xc000003e, fork: [57, 58], clone: 56, clone3: 435, x32: true },
  arm64: { audit: 0xc00000b7, fork: [], clone: 220, clone3: 435, x32: false },
};

type Step = { code: number; k: number; yes?: string; no?: string; label?: string };

/**
 * A filter that lets the sandboxed process run (and make threads) but not make another process: `fork` and `vfork`
 * fail with EPERM, `clone` fails with EPERM unless it makes a thread (CLONE_THREAD), and `clone3`, whose flags sit
 * behind a pointer a filter cannot read, fails with ENOSYS so libc falls back to `clone`. Every other syscall
 * passes, `execve` too: it replaces the process, it makes none, and bubblewrap's own final `execve` of the gateway
 * runs under this filter, so it could not be denied. A call from another architecture (32-bit on x86-64, x32)
 * kills the process, or it would reach `fork` under a number the filter does not know.
 */
export function noSubprocessFilter(arch: string = process.arch): Buffer {
  const spec = ARCHES[arch];
  if (!spec) throw new Error(`No subprocess filter for ${arch}: only ${Object.keys(ARCHES).join(" and ")}.`);
  const steps: Step[] = [
    { code: LD_ABS, k: OFFSET_ARCH },
    { code: JEQ, k: spec.audit, no: "kill" },
    { code: LD_ABS, k: OFFSET_NR },
    ...(spec.x32 ? [{ code: JSET, k: X32_BIT, yes: "kill" }] : []),
    ...spec.fork.map((nr) => ({ code: JEQ, k: nr, yes: "deny" })),
    { code: JEQ, k: spec.clone3, yes: "nosys" },
    { code: JEQ, k: spec.clone, yes: "clone", no: "allow" },
    { code: RET, k: SECCOMP_RET_ALLOW, label: "allow" },
    { code: LD_ABS, k: OFFSET_ARG0_LOW, label: "clone" },
    { code: JSET, k: CLONE_THREAD, yes: "thread" },
    { code: RET, k: SECCOMP_RET_ERRNO | EPERM, label: "deny" },
    { code: RET, k: SECCOMP_RET_ALLOW, label: "thread" },
    { code: RET, k: SECCOMP_RET_ERRNO | ENOSYS, label: "nosys" },
    { code: RET, k: SECCOMP_RET_KILL_PROCESS, label: "kill" },
  ];
  const at = (label: string | undefined, from: number) => {
    if (label === undefined) return 0;
    const to = steps.findIndex((step) => step.label === label);
    if (to <= from || to - from - 1 > 255) throw new Error(`Bad filter jump to ${label}.`);
    return to - from - 1;
  };
  const program = Buffer.alloc(steps.length * 8);
  steps.forEach((step, index) => {
    program.writeUInt16LE(step.code, index * 8);
    program.writeUInt8(at(step.yes, index), index * 8 + 2);
    program.writeUInt8(at(step.no, index), index * 8 + 3);
    program.writeUInt32LE(step.k, index * 8 + 4);
  });
  return program;
}

let filterDir: string | undefined;
/** The filter as a file bwrap reads on fd 3, in a directory only this process (and not the gateway) can write. */
function filterFile(): string {
  if (!filterDir) {
    const dir = mkdtempSync(path.join(tmpdir(), "kinbot-seccomp-"));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    filterDir = dir;
  }
  const file = path.join(filterDir, `no-subprocess-${process.arch}.bpf`);
  if (!existsSync(file)) writeFileSync(file, noSubprocessFilter(), { mode: 0o400 });
  return file;
}

// ---- bubblewrap -----------------------------------------------------------------------------------------------

/** The first `bwrap` on PATH, then /usr/bin. */
export function findBwrap(searchPath: string = process.env.PATH ?? ""): string | null {
  for (const dir of [...searchPath.split(path.delimiter), "/usr/bin"]) {
    const candidate = path.join(dir, "bwrap");
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}

const SANDBOX_FLAGS = [
  // A mount, process, IPC and UTS view of its own; no way to make another user namespace, which would hand it
  // capabilities over its own mounts. The network is the host's: the gateway talks to a fake T3 on 127.0.0.1.
  "--unshare-user",
  "--unshare-pid",
  "--unshare-ipc",
  "--unshare-uts",
  "--unshare-cgroup-try",
  "--disable-userns",
  "--assert-userns-disabled",
  "--die-with-parent",
  "--new-session",
  "--proc",
  "/proc",
  "--dev",
  "/dev",
];

/** `--symlink` or `--ro-bind` for each of these that exists, so a usr-merged and a split system both load libc. */
function systemLibraries(): string[] {
  const flags = ["--ro-bind", "/usr", "/usr", "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache"];
  for (const dir of ["/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"]) {
    if (!existsSync(dir)) continue;
    flags.push(...(lstatSync(dir).isSymbolicLink() ? ["--symlink", readlinkSync(dir), dir] : ["--ro-bind", dir, dir]));
  }
  return flags;
}

export type BwrapStatus = { ok: true; bwrap: string } | { ok: false; reason: string };
let status: BwrapStatus | undefined;
/** Whether this machine runs a sandbox like the fixture's: bwrap is there and starts with the fixture's own flags. */
export function bwrapStatus(): BwrapStatus {
  if (status) return status;
  if (process.platform !== "linux") return (status = { ok: false, reason: "bubblewrap is Linux only" });
  if (!ARCHES[process.arch]) return (status = { ok: false, reason: `no subprocess filter for ${process.arch}` });
  const bwrap = findBwrap();
  if (!bwrap) return (status = { ok: false, reason: `bwrap is not installed. ${BWRAP_HELP}` });
  const run = spawnSync(bwrap, [...SANDBOX_FLAGS, ...systemLibraries(), "--", "/usr/bin/true"], { encoding: "utf8" });
  if (run.status === 0) return (status = { ok: true, bwrap });
  const said = (run.stderr || run.error?.message || `exit ${run.status}`).trim();
  return (status = { ok: false, reason: `${bwrap} cannot start a sandbox (${said}). ${BWRAP_HELP}` });
}

/**
 * The command that runs `runtime` (and the arguments after it) in a sandbox whose filesystem is the system's
 * libraries, the runtime's own executable, `readOnly` and `writable`, nothing else, and, unless `subprocesses`, with
 * no way to start a process. The arguments end with the runtime, so a caller appends the script. Throws where
 * `bwrapStatus` is not ok.
 */
export function bwrapInvocation({
  runtime,
  readOnly,
  writable,
  subprocesses = false,
}: {
  runtime: string;
  readOnly: string[];
  writable: string;
  subprocesses?: boolean;
}): { command: string; args: string[] } {
  const found = bwrapStatus();
  if (!found.ok) throw new Error(found.reason);
  const { bwrap } = found;
  const executable = realpathSync(runtime);
  const mounts = [executable, ...readOnly].flatMap((dir) => ["--ro-bind", dir, dir]);
  const args = [
    ...SANDBOX_FLAGS,
    ...systemLibraries(),
    ...mounts,
    "--bind",
    writable,
    writable,
    "--remount-ro",
    "/",
    "--chdir",
    writable,
    ...(subprocesses ? [] : ["--seccomp", "3"]),
    "--",
    executable,
  ];
  // Without the filter bwrap is the command. With it, a shell opens the filter on fd 3 and becomes bwrap, so the
  // caller's spawn, kill and exit handling are the same as for any other command.
  return subprocesses
    ? { command: bwrap, args }
    : { command: "/bin/sh", args: ["-c", 'exec "$@" 3<"$0"', filterFile(), bwrap, ...args] };
}
