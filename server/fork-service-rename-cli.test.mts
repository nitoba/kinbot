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
  realpathSync,
  rmSync,
  symlinkSync,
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
  // The old unit is enabled, as it is on a machine that runs Kinbot.
  mkdirSync(path.join(units, "default.target.wants"));
  symlinkSync("../threebot.service", path.join(units, "default.target.wants", "threebot.service"));
  writeFileSync(path.join(home, "t3-token"), "token\n");
  mkdirSync(path.join(units, "threebot.service.d"));
  writeFileSync(path.join(units, "threebot.service.d", "override.conf"), "[Service]\nNice=5\n");
  // The systemctl of the real one, as far as units go (checked offline with `--root`): `enable` links the unit into
  // default.target.wants and makes the link its Alias= asks for, and when a real file already has the alias's name it fails
  // ("File threebot.service already exists", rc 1) *after* making the wants link. `disable` takes the links away.
  const failFlag = path.join(root, "fail-enable"); // while it exists, enabling the new unit fails outright: a rename that falls back
  writeFileSync(
    path.join(fakebin, "systemctl"),
    `#!/bin/sh
echo "$@" >> "${calls}"
U="${units}"
W="$U/default.target.wants"
case "$*" in
  *"disable --now kinbot.service"*) rm -f "$W/kinbot.service"; [ -L "$U/threebot.service" ] && rm -f "$U/threebot.service" ;;
  *"disable --now threebot.service"*) rm -f "$W/threebot.service" ;;
  *"enable --now threebot.service"*) mkdir -p "$W"; ln -sfn ../threebot.service "$W/threebot.service" ;;
  *"enable --now kinbot.service"*)
    [ -e "${failFlag}" ] && { echo "enable failed" >&2; exit 1; }
    mkdir -p "$W"; ln -sfn ../kinbot.service "$W/kinbot.service"
    if grep -q '^Alias=threebot.service' "$U/kinbot.service"; then
      if [ -e "$U/threebot.service" ] && [ ! -L "$U/threebot.service" ]; then echo "File $U/threebot.service already exists" >&2; exit 1; fi
      ln -sfn kinbot.service "$U/threebot.service"
    fi ;;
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
  const files = () =>
    readdirSync(units)
      .filter((name) => name !== "default.target.wants")
      .toSorted();
  /** The gateways a login would start: every unit file the wants folder reaches (a link to nothing starts nothing). */
  const started = () => {
    const wants = path.join(units, "default.target.wants");
    const reached = existsSync(wants)
      ? readdirSync(wants).flatMap((name) =>
          existsSync(path.join(wants, name)) ? [realpathSync(path.join(wants, name))] : [],
        )
      : [];
    return [...new Set(reached)].map((file) => path.basename(file)).toSorted();
  };
  const regularUnits = () =>
    files().filter((name) => name.endsWith(".service") && lstatSync(path.join(units, name)).isFile());
  return { root, home, units, calls, cli, files, regularUnits, started, failFlag, port };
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

// ---- `service install` and `up` while the old name is installed ----

const OLD_ONLY = ["threebot.service"]; // what a login would start, and the only unit

test(
  "service install and up, with the rename falling back: nothing is written beside threebot.service, whatever the order",
  linux,
  async (t) => {
    const w = await setup(t);
    writeFileSync(w.failFlag, "x\n"); // enabling the new unit fails: the rename puts the old one back
    const before = readFileSync(path.join(w.units, "threebot.service"), "utf8");
    const state = () => ({ files: w.files(), regular: w.regularUnits(), started: w.started() });
    const untouched = { files: ["threebot.service", "threebot.service.d"], regular: OLD_ONLY, started: OLD_ONLY };
    assert.deepEqual(state(), untouched);

    const install = await w.cli("service", "install");
    assert.equal(install.code, 1, install.out);
    assert.match(install.out, /nothing was written/);
    assert.match(install.out, /service rename/);
    assert.doesNotMatch(
      install.out,
      /service install/,
      "and it doesn't tell anyone to run the command that just refused",
    );
    assert.deepEqual(state(), untouched);
    assert.equal(readFileSync(path.join(w.units, "threebot.service"), "utf8"), before);

    const up = await w.cli("up", "--port", String(w.port), "--t3-url", "http://127.0.0.1:1");
    assert.equal(up.code, 1, up.out);
    assert.match(up.out, /nothing was written/);
    assert.doesNotMatch(up.out, /Installed the background service/);
    assert.deepEqual(state(), untouched);

    // The fall-back's own words: how to try again.
    const renamed = JSON.parse(readFileSync(path.join(w.home, "runtime", "service-rename.json"), "utf8"));
    assert.equal(renamed.status, "fell-back");
    assert.match(renamed.note, /kinbot service rename/);
    assert.doesNotMatch(renamed.note, /service install/);

    // Once whatever failed is fixed, the same commands end with one unit.
    rmSync(w.failFlag);
    const again = await w.cli("service", "install");
    assert.equal(again.code, 0, again.out);
    assert.deepEqual(w.regularUnits(), ["kinbot.service"]);
    assert.deepEqual(w.started(), ["kinbot.service"]);
    assert.equal(lstatSync(path.join(w.units, "threebot.service")).isSymbolicLink(), true);
  },
);

test(
  "service install and up with the old name installed and the rename working end with exactly one unit",
  linux,
  async (t) => {
    for (const command of [
      ["service", "install"],
      ["up", "--port", "PORT", "--t3-url", "http://127.0.0.1:1"],
    ]) {
      const w = await setup(t);
      const result = await w.cli(...command.map((arg) => (arg === "PORT" ? String(w.port) : arg)));
      assert.equal(result.code, 0, `${command[0]}: ${result.out}`);
      assert.deepEqual(w.regularUnits(), ["kinbot.service"], command[0]);
      assert.deepEqual(w.started(), ["kinbot.service"], `${command[0]}: one gateway starts at login`);
      const unit = readFileSync(path.join(w.units, "kinbot.service"), "utf8");
      assert.match(unit, /^Environment=OWNER_SECRET_SETTING=keepme$/m);
      assert.match(unit, /^Alias=threebot\.service$/m);
      assert.equal(
        readFileSync(path.join(w.units, "kinbot.service.d", "override.conf"), "utf8"),
        "[Service]\nNice=5\n",
      );
    }
  },
);

test("a machine that was never Threebot's gets a unit with no trace of the old name", linux, async (t) => {
  const w = await setup(t);
  rmSync(path.join(w.units, "threebot.service"));
  rmSync(path.join(w.units, "threebot.service.d"), { recursive: true });
  rmSync(path.join(w.units, "default.target.wants", "threebot.service"));
  const result = await w.cli("service", "install");
  assert.equal(result.code, 0, result.out);
  const unit = readFileSync(path.join(w.units, "kinbot.service"), "utf8");
  assert.doesNotMatch(unit, /threebot/i);
  assert.deepEqual(w.started(), ["kinbot.service"]);
});
