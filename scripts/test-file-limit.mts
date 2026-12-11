// Loaded into every test file's process by check.mts (`--import`). Node's `--test-timeout` times tests, not a file: one that never
// gets to its tests (a top-level await that never settles while a timer or socket keeps it alive) held the gate until it was killed
// from outside, and the runner then named the files after it, not it. Past this limit the file ends, named with what keeps it
// alive, and the run goes on.
//
// A file whose tests all passed but that doesn't end fails too. From in here it looks the same as one still waiting at a
// top-level await, with tests nobody has seen yet, so passing it could hide them; and what it leaves open is a leak, the
// test's or the app's.
import path from "node:path";

// The longest file, a fixture one on CI, takes about 2 minutes. The variable is for this file's own test.
const FILE_LIMIT_MS = Number(process.env.KINBOT_TEST_FILE_LIMIT_MS) || 5 * 60_000;

type Handle = {
  constructor?: { name?: string };
  fd?: number;
  spawnargs?: string[];
  address?: () => unknown;
  localPort?: number;
  remotePort?: number;
};

/** What keeps this process alive: Node's own list, then each server, socket and child in words. */
function keptAliveBy(): string {
  const counts = new Map<string, number>();
  for (const kind of process.getActiveResourcesInfo()) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const lines = [[...counts].map(([kind, count]) => (count > 1 ? `${kind} ×${count}` : kind)).join(", ") || "nothing"];
  // Undocumented, and the only way to a port or a command line; without it the list above stands.
  const { _getActiveHandles: activeHandles } = process as { _getActiveHandles?: () => Handle[] };
  const handles = activeHandles?.() ?? [];
  for (const handle of handles) {
    if (handle.fd !== undefined && handle.fd >= 0 && handle.fd <= 2) continue; // the runner's own pipes
    const name = handle.constructor?.name ?? "?";
    if (handle.spawnargs) lines.push(`${name}: ${handle.spawnargs.join(" ").slice(0, 200)}`);
    else if (handle.remotePort) lines.push(`${name}: port ${handle.localPort} to port ${handle.remotePort}`);
    else if (name === "Server") lines.push(`${name}: ${JSON.stringify(handle.address?.())}`);
    else lines.push(name);
  }
  return lines.map((line) => `  ${line}`).join("\n");
}

// Node's runner marks its children; the runner itself, and a file run on its own, are left alone.
if (process.env.NODE_TEST_CONTEXT) {
  setTimeout(() => {
    const file = path.relative(process.cwd(), process.argv[1] ?? "") || "this test file";
    console.error(
      `\nHung: ${file} ran past ${FILE_LIMIT_MS / 60_000} minutes; ended.\n` +
        `Still open (PipeWrap is the runner's; Timeout is a timer still waiting):\n${keptAliveBy()}\n` +
        "Close it where the test ends. If its tests all passed, one after a top-level await may still not have run.",
    );
    process.exit(124);
  }, FILE_LIMIT_MS).unref(); // A file that is done ends as it would: this never keeps it running.
}
