// `kinbot uninstall` on a temp folder: the service stop is a fake, so nothing on this machine is touched.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertPurgeable, CONFIRM_HINT_PT, isYes, LAUNCHER_MARK, uninstallKinbot } from "./fork-uninstall.mts";

function install() {
  const root = mkdtempSync(path.join(tmpdir(), "kb-uninstall-"));
  const home = path.join(root, "home", ".threebot");
  const binDir = path.join(root, "home", ".local", "bin");
  mkdirSync(path.join(home, "runtime", "versions", "0.2.0"), { recursive: true });
  mkdirSync(path.join(home, "bots", "notas"), { recursive: true });
  writeFileSync(path.join(home, "bots", "notas", "bot.json"), "{}");
  writeFileSync(path.join(home, ".env"), "PORT=3780\n");
  writeFileSync(path.join(home, "t3-token"), "token\n");
  writeFileSync(path.join(home, "runtime-choice"), "node\n");
  mkdirSync(binDir, { recursive: true });
  for (const name of ["kinbot", "threebot"])
    writeFileSync(path.join(binDir, name), `#!/bin/sh\n# ${LAUNCHER_MARK}: runs the installed version.\n`);
  const said: string[] = [];
  let stopped = 0;
  const options = (extra: Partial<Parameters<typeof uninstallKinbot>[0]> = {}) => ({
    home,
    binDir,
    userHome: path.join(root, "home"),
    say: (line: string) => said.push(line),
    serviceInstalled: () => true,
    removeService: async () => {
      stopped++;
    },
    confirm: async () => {
      throw new Error("asked when it shouldn't");
    },
    ...extra,
  });
  return { root, home, binDir, said, options, stopped: () => stopped };
}

test("uninstall stops the service, removes the launchers and the installed versions, and keeps every piece of data", async () => {
  const m = install();
  const result = await uninstallKinbot(m.options());
  assert.equal(m.stopped(), 1);
  assert.deepEqual(result.launchersRemoved, [path.join(m.binDir, "kinbot"), path.join(m.binDir, "threebot")]);
  assert.equal(result.data, "kept");
  assert.equal(result.versionsRemoved, true);
  assert.equal(existsSync(path.join(m.binDir, "kinbot")), false);
  assert.equal(existsSync(path.join(m.binDir, "threebot")), false);
  assert.equal(existsSync(path.join(m.home, "runtime")), false);
  for (const kept of ["bots/notas/bot.json", ".env", "t3-token", "runtime-choice"])
    assert.equal(existsSync(path.join(m.home, kept)), true, kept);
  assert.ok(
    m.said.some((line) => line.includes("Seus dados continuam em") && line.includes("kinbot uninstall --purge")),
    m.said.join("\n"),
  );
  assert.ok(m.said.includes("O T3 Code e o Bun continuam instalados."));
});

test("a `kinbot` somebody else wrote is left alone, and a second run has nothing left to do", async () => {
  const m = install();
  writeFileSync(path.join(m.binDir, "threebot"), "#!/bin/sh\necho mine\n");
  const first = await uninstallKinbot(m.options());
  assert.deepEqual(first.launchersKept, [path.join(m.binDir, "threebot")]);
  assert.equal(readFileSync(path.join(m.binDir, "threebot"), "utf8"), "#!/bin/sh\necho mine\n");
  const again = await uninstallKinbot(m.options({ serviceInstalled: () => false }));
  assert.equal(again.service, false);
  assert.equal(again.versionsRemoved, false);
  assert.deepEqual(again.launchersRemoved, []);
  assert.ok(m.said.includes("O Kinbot não estava instalado como serviço."));
});

test("--purge asks first: no answer keeps the data, a yes deletes the whole folder", async () => {
  const declined = install();
  const asked: string[] = [];
  const no = await uninstallKinbot(
    declined.options({ purge: true, confirm: async (question) => (asked.push(question), false) }),
  );
  assert.equal(no.data, "declined");
  assert.equal(asked.length, 1);
  assert.match(asked[0], /Apagar TODOS os dados do Kinbot em .*\.threebot/);
  assert.equal(existsSync(path.join(declined.home, "bots", "notas", "bot.json")), true);

  const accepted = install();
  const yes = await uninstallKinbot(accepted.options({ purge: true, confirm: async () => true }));
  assert.equal(yes.data, "purged");
  assert.equal(existsSync(accepted.home), false);
  assert.equal(existsSync(path.join(accepted.binDir, "kinbot")), false);
});

test("--purge refuses a folder that is not Kinbot's own, before it removes anything", async () => {
  const m = install();
  const userHome = path.join(m.root, "home");
  assert.throws(() => assertPurgeable("/", userHome), /não parece uma pasta de dados/);
  assert.throws(() => assertPurgeable(userHome, userHome), /não parece uma pasta de dados/);
  assert.throws(() => assertPurgeable("relative/dir", userHome), /não parece uma pasta de dados/);
  assert.throws(() => assertPurgeable("/data", userHome), /não parece uma pasta de dados/);
  assert.doesNotThrow(() => assertPurgeable(m.home, userHome));
  await assert.rejects(
    uninstallKinbot(m.options({ home: userHome, purge: true, confirm: async () => true })),
    /não parece/,
  );
  assert.equal(m.stopped(), 0, "the service is still there when the folder is refused");
  assert.equal(existsSync(path.join(m.binDir, "kinbot")), true);
});

test("`kinbot help` lists uninstall with its two options", () => {
  const home = mkdtempSync(path.join(tmpdir(), "kb-uninstall-help-"));
  const cli = path.join(path.dirname(new URL(import.meta.url).pathname), "cli.mts");
  const result = spawnSync(process.execPath, [cli, "help"], {
    env: { PATH: process.env.PATH, HOME: home, THREEBOT_HOME: home },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ {2}uninstall {10}Remove the background service/m);
  assert.match(result.stdout, /--purge {10}Also delete the data in THREEBOT_HOME \(asks first\)/);
});

test("the purge question is Portuguese, so it shows [s/N] and takes s and sim as well as y and yes", () => {
  assert.equal(CONFIRM_HINT_PT, "s/N");
  for (const yes of ["s", "S", "sim", "Sim", " SIM ", "y", "yes", "Yes"]) assert.equal(isYes(yes), true, yes);
  for (const no of ["", "n", "não", "nao", "no", "ss", "simm", "yep", "sí"]) assert.equal(isYes(no), false, no);
});

test("uninstall takes the names away before the runtime folder goes, says what it did, and a failure there never stops it", async () => {
  const m = install();
  let sawRuntime: boolean | undefined;
  await uninstallKinbot(
    m.options({
      removeAddress: async () => {
        sawRuntime = existsSync(path.join(m.home, "runtime")); // the proxy's own copy of portless lives elsewhere; Kinbot's runtime is still there
        return ["Removed the name kinbot.localhost."];
      },
    }),
  );
  assert.equal(sawRuntime, true);
  assert.ok(m.said.includes("Removed the name kinbot.localhost."));
  assert.equal(existsSync(path.join(m.home, "runtime")), false);

  const failing = install();
  const result = await uninstallKinbot(
    failing.options({
      removeAddress: async () => {
        throw new Error("portless is gone");
      },
    }),
  );
  assert.equal(result.versionsRemoved, true);
  assert.equal(failing.stopped(), 1);
  assert.ok(
    failing.said.some((line) => line.includes("Não consegui conferir o endereço https://kinbot.localhost")),
    failing.said.join("\n"),
  );
});
