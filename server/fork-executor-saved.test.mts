// fork: the Executor setup saved in the app: where the token lives, and that it wins over the environment.
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { executorCredential, publicExecutorConfiguration } from "./executor-config.mts";
import { assertAppKeys } from "./fork-app-keys.mts";
import {
  createSavedExecutorStore,
  executorConfigurationWith,
  parseSaved,
  tokenHint,
  type SavedExecutor,
} from "./fork-executor-saved.mts";

const TOKEN = "exe_live_0123456789abcdefghij3f9a";
const cloud = { backend: "cloud", organization: "acme-home", url: null, token: TOKEN } as const;
const quiet = () => {};

async function folder() {
  const dir = await mkdtemp(path.join(tmpdir(), "executor-saved-"));
  return { dir, file: path.join(dir, "executor.json"), done: () => rm(dir, { recursive: true, force: true }) };
}

test("the token is kept in a private file, and only its last four characters are ever shown", async () => {
  const where = await folder();
  try {
    const store = createSavedExecutorStore(where.file);
    assert.equal(store.read(), null);
    await store.save(cloud);
    assert.equal(store.read()?.token, TOKEN);
    if (process.platform !== "win32") assert.equal((await stat(where.file)).mode & 0o077, 0, "no group or other bits");
    // A second store, as after a restart, reads the same file.
    assert.equal(createSavedExecutorStore(where.file).read()?.organization, "acme-home");
    assert.equal(tokenHint(TOKEN), "••••3f9a");
    assert.doesNotMatch(tokenHint(TOKEN), /0123456789/);
    // A short token shows nothing of itself.
    assert.equal(tokenHint("short"), "••••");
  } finally {
    await where.done();
  }
});

test("disconnecting removes the saved token and the file", async () => {
  const where = await folder();
  try {
    const store = createSavedExecutorStore(where.file);
    await store.save(cloud);
    await store.clear();
    assert.equal(store.read(), null);
    await assert.rejects(readFile(where.file), { code: "ENOENT" });
    await store.clear(); // nothing there is fine
  } finally {
    await where.done();
  }
});

test("a write checks the keys' folder first and writes nothing when it can't be trusted", async () => {
  const where = await folder();
  try {
    let refuse = true;
    const store = createSavedExecutorStore(where.file, {
      beforeWrite: () => {
        if (refuse) throw new Error("the keys' folder became a link");
      },
    });
    await assert.rejects(store.save(cloud), /became a link/);
    await assert.rejects(readFile(where.file), { code: "ENOENT" });
    assert.equal(store.read(), null);
    refuse = false;
    await store.save(cloud);
    refuse = true;
    await assert.rejects(store.clear(), /became a link/);
    assert.equal(store.read()?.token, TOKEN, "a refused clear leaves the setup as it was");
  } finally {
    await where.done();
  }
});

test("a file edited by hand into something unusable is ignored, never half used", async () => {
  const where = await folder();
  try {
    for (const bad of [
      "not json",
      "[]",
      JSON.stringify({ backend: "other", token: TOKEN, organization: "x" }),
      JSON.stringify({ backend: "cloud", token: TOKEN, organization: "" }),
      JSON.stringify({ backend: "cloud", token: "two words", organization: "x" }),
      JSON.stringify({ backend: "self-hosted", token: TOKEN, organization: "", url: "" }),
    ]) {
      await writeFile(where.file, bad);
      assert.equal(createSavedExecutorStore(where.file).read(), null, bad);
    }
    assert.equal(parseSaved(null), null);
    await assert.rejects(createSavedExecutorStore(where.file).save({ ...cloud, token: "has spaces" }), /not valid/);
  } finally {
    await where.done();
  }
});

const saved = (extra: Partial<SavedExecutor> = {}): SavedExecutor => ({
  ...cloud,
  savedAt: "2026-12-07T00:00:00Z",
  ...extra,
});

test("what is saved in the app wins over the environment", () => {
  const env = {
    EXECUTOR_BACKEND: "self-hosted",
    EXECUTOR_URL: "http://127.0.0.1:4400",
    EXECUTOR_TOKEN: "env-self-hosted-token-aaaa",
  };
  const configuration = executorConfigurationWith(saved(), env, quiet);
  assert.equal(configuration.active, "cloud");
  assert.equal(configuration.profile?.kind, "cloud");
  assert.equal(configuration.profile?.organization, "acme-home");
  assert.equal(configuration.profile?.mcpUrl, "https://mcp.executor.sh/org/acme-home/mcp");
  assert.equal(executorCredential(configuration.profile), TOKEN);
  // The environment's profile stays as the backup, never as the active one.
  assert.equal(configuration.profiles["self-hosted"]?.publicUrl, "http://127.0.0.1:4400");
  assert.equal(publicExecutorConfiguration(configuration).backupAvailable, true);
});

test("a saved self-hosted Executor is built from its address, and its organization is optional", () => {
  const configuration = executorConfigurationWith(
    saved({ backend: "self-hosted", url: "https://executor.home.lan", organization: "" }),
    { EXECUTOR_BACKEND: "cloud", EXECUTOR_CLOUD_ORG: "env-org", EXECUTOR_CLOUD_TOKEN: "env-cloud-token" },
    quiet,
  );
  assert.equal(configuration.active, "self-hosted");
  assert.equal(configuration.profile?.apiUrl, "https://executor.home.lan");
  assert.equal(configuration.profile?.organization, "executor");
  assert.equal(configuration.profile?.mcpUrl, "https://executor.home.lan/mcp");
  const named = executorConfigurationWith(
    saved({ backend: "self-hosted", url: "https://executor.home.lan", organization: "acme" }),
    {},
    quiet,
  );
  assert.equal(named.profile?.mcpUrl, "https://executor.home.lan/org/acme/mcp");
});

test("with nothing saved the environment is used as before, and a file token variable is not mixed in", () => {
  const env = { EXECUTOR_BACKEND: "cloud", EXECUTOR_CLOUD_ORG: "env-org", EXECUTOR_CLOUD_TOKEN: "env-token-value" };
  const configuration = executorConfigurationWith(null, env, quiet);
  assert.equal(configuration.profile?.organization, "env-org");
  assert.equal(executorCredential(configuration.profile), "env-token-value");
  // The saved token replaces a token file too: setting both would be an error in the environment's own rules.
  const both = executorConfigurationWith(
    saved(),
    { ...env, EXECUTOR_CLOUD_TOKEN: undefined, EXECUTOR_CLOUD_TOKEN_FILE: "/nope" },
    quiet,
  );
  assert.equal(executorCredential(both.profile), TOKEN);
  // Nothing saved, nothing in the environment: not set up, and nothing throws.
  const none = executorConfigurationWith(null, {}, quiet);
  assert.equal(none.profile, null);
  assert.equal(publicExecutorConfiguration(none).configured, false);
});

test("a saved setup the rules refuse falls back to the environment and says why, without the token", () => {
  const warnings: string[] = [];
  const env = { EXECUTOR_BACKEND: "cloud", EXECUTOR_CLOUD_ORG: "env-org", EXECUTOR_CLOUD_TOKEN: "env-token-value" };
  const configuration = executorConfigurationWith(
    saved({ backend: "self-hosted", url: "ftp://executor.home.lan" }),
    env,
    (message) => warnings.push(message),
  );
  assert.equal(configuration.profile?.organization, "env-org");
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], new RegExp(TOKEN));
});

test("the public view of a saved setup never carries the token", () => {
  const configuration = executorConfigurationWith(saved(), {}, quiet);
  const view = JSON.stringify(publicExecutorConfiguration(configuration));
  assert.doesNotMatch(view, new RegExp(TOKEN));
  assert.match(view, /"hasToken":true/);
});

test("a link at the file's name is never read, a write replaces it without following it, and the keys' folder as a link refuses the write", async () => {
  const where = await folder();
  try {
    const target = path.join(where.dir, "elsewhere.json");
    await writeFile(target, JSON.stringify({ ...cloud, savedAt: "x" }), { mode: 0o600 });
    await symlink(target, where.file);
    const warnings: string[] = [];
    const store = createSavedExecutorStore(where.file, { warn: (message) => warnings.push(message) });
    assert.equal(store.read(), null, "a planted link is not followed");
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(warnings[0], new RegExp(TOKEN));
    await store.save({ ...cloud, token: "exe_live_another_token_0000zzzz" });
    assert.equal((await lstat(where.file)).isSymbolicLink(), false, "the link is replaced");
    assert.equal(JSON.parse(await readFile(target, "utf8")).token, TOKEN, "what it pointed at is untouched");
    assert.equal(createSavedExecutorStore(where.file).read()?.token, "exe_live_another_token_0000zzzz");

    // A keys' folder that became a link: the check before the write refuses it.
    const real = path.join(where.dir, "real-keys");
    await mkdir(real, { mode: 0o700 });
    const linked = path.join(where.dir, "keys-link");
    await symlink(real, linked);
    const guarded = createSavedExecutorStore(path.join(linked, "executor.json"), {
      beforeWrite: () => assertAppKeys(linked),
    });
    await assert.rejects(guarded.save(cloud), /can't be trusted/);
    assert.deepEqual(await readdir(real), [], "nothing was written through it");
  } finally {
    await where.done();
  }
});

test("a file open to group or others is refused, never read", { skip: process.platform === "win32" }, async () => {
  const where = await folder();
  try {
    await writeFile(where.file, JSON.stringify({ ...cloud, savedAt: "x" }), { mode: 0o644 });
    await chmod(where.file, 0o644);
    const warnings: string[] = [];
    assert.equal(createSavedExecutorStore(where.file, { warn: (message) => warnings.push(message) }).read(), null);
    assert.equal(warnings.length, 1);
    await chmod(where.file, 0o600);
    assert.equal(createSavedExecutorStore(where.file).read()?.token, TOKEN);
  } finally {
    await where.done();
  }
});
