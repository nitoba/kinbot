// The reviewer's probe, through the real CLI: a 0.2.0 unit that runs Node and holds the owner's own settings, a Bun that is new
// enough, and a fake `systemctl` that only writes down what it was asked (and makes the Alias= link `enable` makes). The unit has
// to end up as exactly one gateway unit under the new name, with the owner's settings, the alias and the drop-in; and the Bun
// move never writes a unit of its own while the old name is still the installed one. Linux only; nothing outside a temp folder.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { testDir } from "./fork-testdirs.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);
const linux = { skip: process.platform !== "linux" && "systemd units are Linux's" };

const NODE_UNIT = (home: string, node: string) => `[Unit]
Description=Kinbot
After=network-online.target

[Service]
ExecStart=${node} ${home}/runtime/current/server/cli.mjs serve
WorkingDirectory=${home}
Environment=PATH=/usr/local/bin:/usr/bin
Environment=THREEBOT_HOME=${home} OWNER_SECRET_SETTING=keepme THREEBOT_SERVICE=1
Environment="OWNER_SPACED=a b"
Restart=always

[Install]
WantedBy=default.target
`;

async function setup(t: TestContext) {
  const root = testDir("kb-svc-cli-");
  const home = path.join(root, "data");
  const config = path.join(root, "config");
  const units = path.join(config, "systemd", "user");
  const fakebin = path.join(root, "fakebin");
  const calls = path.join(root, "systemctl.calls");
  for (const dir of [path.join(home, "runtime"), units, fakebin, path.join(home, "logs")])
    mkdirSync(dir, { recursive: true });
  // A Node the unit names that exists (it is never run): what a person's own Node is.
  const node = path.join(root, "tools", "node");
  mkdirSync(path.dirname(node), { recursive: true });
  writeFileSync(node, "#!/bin/sh\n");
  chmodSync(node, 0o755);
  writeFileSync(path.join(units, "threebot.service"), NODE_UNIT(home, node));
  mkdirSync(path.join(units, "threebot.service.d"));
  writeFileSync(path.join(units, "threebot.service.d", "override.conf"), "[Service]\nNice=5\n");
  // `enable --now kinbot.service` makes the link its Alias= asks for, the way systemd does; `disable` takes it away.
  writeFileSync(
    path.join(fakebin, "systemctl"),
    `#!/bin/sh
echo "$@" >> "${calls}"
U="${units}"
case "$*" in
  *"disable --now kinbot.service"*) rm -f "$U/threebot.service" ;;
  *"enable --now kinbot.service"*) if grep -q '^Alias=threebot.service' "$U/kinbot.service"; then ln -sfn kinbot.service "$U/threebot.service"; fi ;;
esac
exit 0
`,
  );
  chmodSync(path.join(fakebin, "systemctl"), 0o755);
  // The gateway, for the helpers that wait for it: it answers as a Bun one.
  const gateway = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, version: "0.3.0", runtime: "bun" }));
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => void gateway.close());
  const port = (gateway.address() as { port: number }).port;
  const cli = async (...args: string[]) => {
    try {
      const done = await exec(process.execPath, [path.join(here, "cli.mjs"), ...args], {
        env: {
          PATH: `${fakebin}:${path.dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`, // Bun is looked for on it when the tests run under Node
          HOME: root,
          XDG_CONFIG_HOME: config,
          KINBOT_HOME: home, // a folder of its own: the move of ~/.threebot is not what this is about
          PORT: String(port),
          KINBOT_INSTALL_BIN_DIR: path.join(root, "bin"),
        },
        timeout: 120_000,
      });
      return { code: 0, out: done.stdout + done.stderr };
    } catch (error) {
      const e = error as { code?: number; stdout?: string; stderr?: string };
      return { code: e.code ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  };
  const files = () => readdirSync(units).toSorted();
  const regularUnits = () =>
    files().filter((name) => name.endsWith(".service") && lstatSync(path.join(units, name)).isFile());
  return { root, home, units, calls, cli, files, regularUnits };
}

test(
  "service migrate while the unit still has its Threebot name writes nothing: the rename comes first",
  linux,
  async (t) => {
    const w = await setup(t);
    const before = readFileSync(path.join(w.units, "threebot.service"), "utf8");
    const result = await w.cli("service", "migrate");
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /service rename/);
    assert.deepEqual(w.files(), ["threebot.service", "threebot.service.d"], "no second unit");
    assert.equal(readFileSync(path.join(w.units, "threebot.service"), "utf8"), before);
    assert.equal(existsSync(w.calls), false, "systemctl was not asked to do anything");
    assert.equal(existsSync(path.join(w.home, "runtime-migration.json")), false);
  },
);

test(
  "rename, then the move to Bun: one unit, with the owner's settings, the alias, the old variables and the drop-in",
  linux,
  async (t) => {
    const w = await setup(t);
    const renamed = await w.cli("service", "rename");
    assert.equal(renamed.code, 0, renamed.out);
    assert.deepEqual(w.regularUnits(), ["kinbot.service"]);
    assert.equal(readlinkSync(path.join(w.units, "threebot.service")), "kinbot.service");

    const moved = await w.cli("service", "migrate");
    assert.equal(moved.code, 0, moved.out);
    // Exactly one gateway unit: the file under the new name, and the old name only as the alias link to it.
    assert.deepEqual(w.regularUnits(), ["kinbot.service"]);
    assert.equal(lstatSync(path.join(w.units, "threebot.service")).isSymbolicLink(), true);
    const unit = readFileSync(path.join(w.units, "kinbot.service"), "utf8");
    assert.equal((unit.match(/^ExecStart=/gm) ?? []).length, 1);
    assert.match(unit, /^ExecStart=\S*bun --no-env-file \S+cli\.mjs serve$/m, "it runs Bun now");
    assert.match(unit, /^Environment=OWNER_SECRET_SETTING=keepme$/m, "the owner's own setting");
    assert.match(unit, /^Environment="OWNER_SPACED=a b"$/m);
    assert.match(unit, /^Alias=threebot\.service$/m);
    assert.match(unit, /^Environment=THREEBOT_SERVICE=1$/m);
    assert.match(unit, /^Environment=KINBOT_SERVICE=1$/m);
    assert.equal((unit.match(/THREEBOT_HOME/g) ?? []).length, 1);
    assert.equal(readFileSync(path.join(w.units, "kinbot.service.d", "override.conf"), "utf8"), "[Service]\nNice=5\n");
    const state = JSON.parse(readFileSync(path.join(w.home, "runtime-migration.json"), "utf8"));
    assert.equal(state.status, "done");
  },
);

test("a service that is written again by `service install` keeps the same", linux, async (t) => {
  const w = await setup(t);
  assert.equal((await w.cli("service", "rename")).code, 0);
  const installed = await w.cli("service", "install");
  assert.equal(installed.code, 0, installed.out);
  const unit = readFileSync(path.join(w.units, "kinbot.service"), "utf8");
  assert.match(unit, /^Environment=OWNER_SECRET_SETTING=keepme$/m);
  assert.match(unit, /^Alias=threebot\.service$/m);
  assert.deepEqual(w.regularUnits(), ["kinbot.service"]);
});

test(
  "a Node chosen on purpose (runtime-choice) stays Node through the rename and a rewrite, with the owner's settings",
  linux,
  async (t) => {
    const w = await setup(t);
    writeFileSync(path.join(w.home, "runtime-choice"), "node\n");
    assert.equal((await w.cli("service", "rename")).code, 0);
    const installed = await w.cli("service", "install");
    assert.equal(installed.code, 0, installed.out);
    const unit = readFileSync(path.join(w.units, "kinbot.service"), "utf8");
    assert.match(unit, /^ExecStart=\S*\/node \S+cli\.mjs serve$/m, "still Node");
    assert.match(unit, /^Environment=OWNER_SECRET_SETTING=keepme$/m);
    assert.deepEqual(w.regularUnits(), ["kinbot.service"]);
    assert.equal(readFileSync(path.join(w.home, "runtime-choice"), "utf8"), "node\n");
  },
);
