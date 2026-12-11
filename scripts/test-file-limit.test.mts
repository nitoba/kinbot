import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const limit = new URL("./test-file-limit.mts", import.meta.url).href;

/** Runs one test file under Node's runner with the limit the gate loads, cut to a second and a half. */
function run(source: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "test-file-limit-"));
  try {
    writeFileSync(path.join(dir, "sample.test.mjs"), source);
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const result = spawnSync("node", ["--test", "--test-reporter=tap", `--import=${limit}`, "sample.test.mjs"], {
      cwd: dir,
      env: { ...env, KINBOT_TEST_FILE_LIMIT_MS: "1500" },
      encoding: "utf8",
      timeout: 30_000,
    });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a file whose tests pass but that leaves a server open fails, named, with the server", () => {
  const { status, output } = run(`
    import http from "node:http";
    import { test } from "node:test";
    test("fine", async () => {
      await new Promise((resolve) => http.createServer().listen(0, "127.0.0.1", resolve));
    });
  `);
  assert.equal(status, 1, output);
  assert.match(output, /Hung: sample\.test\.mjs ran past/);
  assert.match(output, /TCPServerWrap/);
  assert.match(output, /Server: \{"address":"127\.0\.0\.1"/);
});

test("a test that never got to run, behind a top-level await, is not passed over", () => {
  const { status, output } = run(`
    import { test } from "node:test";
    test("seen", () => {});
    await new Promise((resolve) => setTimeout(resolve, 60_000));
    test("unseen", () => {});
  `);
  assert.equal(status, 1, output);
  assert.match(output, /Hung: sample\.test\.mjs ran past/);
  assert.match(output, /Timeout/);
});

test("a file that ends on its own is left alone", () => {
  const { status, output } = run(`
    import { test } from "node:test";
    test("fine", () => {});
  `);
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /Hung/);
});
