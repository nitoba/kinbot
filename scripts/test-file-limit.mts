// Loaded into every test file's process by check.mts (`--import`). Node's `--test-timeout` times tests, not a file: one that never
// gets to its tests (a top-level await that never settles while a timer or socket keeps it alive) held the gate until it was killed
// from outside, and the runner then named the files after it, not it. Past this limit the file ends, named, and the run goes on.
import path from "node:path";

const FILE_LIMIT_MS = 5 * 60_000; // The longest file, a fixture one on CI, takes about 2 minutes.

// Node's runner marks its children; the runner itself, and a file run on its own, are left alone.
if (process.env.NODE_TEST_CONTEXT) {
  setTimeout(() => {
    const file = path.relative(process.cwd(), process.argv[1] ?? "") || "this test file";
    console.error(`\nHung: ${file} ran past ${FILE_LIMIT_MS / 60_000} minutes; ended.`);
    process.exit(124);
  }, FILE_LIMIT_MS).unref(); // A file that is done ends as it would: this never keeps it running.
}
