// fork: the fixture behind portless (issue #88): which port it listens on, and how `--named` starts it.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listenFrom, namedFlag, namedInvocation } from "./fixture.mts";

const repo = fileURLToPath(new URL("../", import.meta.url));

test("an explicit --port wins over PORT; PORT is the next choice; any free port is the last", () => {
  assert.deepEqual(listenFrom(4822, { PORT: "4999", HOST: "127.0.0.1" }), { port: 4822 });
  assert.deepEqual(listenFrom(0, { PORT: "4999" }), { port: 0 });
  assert.deepEqual(listenFrom(undefined, { PORT: "4999", HOST: "127.0.0.1" }), { port: 4999 });
  assert.deepEqual(listenFrom(undefined, { PORT: "4999" }), { port: 4999 });
  assert.deepEqual(listenFrom(undefined, {}), { port: 0 });
  assert.deepEqual(listenFrom(undefined, { PORT: "" }), { port: 0 });
});

test("PORT must be a port, and only comes with a loopback HOST", () => {
  for (const PORT of ["abc", "-1", "65536", "49.5"])
    assert.throws(() => listenFrom(undefined, { PORT }), /PORT=/, PORT);
  for (const HOST of ["0.0.0.0", "192.168.1.20", "bot.example.com"])
    assert.throws(() => listenFrom(undefined, { PORT: "4999", HOST }), /loopback/, HOST);
  for (const HOST of ["127.0.0.1", "localhost", "::1", "[::1]"])
    assert.deepEqual(listenFrom(undefined, { PORT: "4999", HOST }), { port: 4999 });
  // A HOST that arrives without PORT (a shell's own variable) changes nothing.
  assert.deepEqual(listenFrom(undefined, { HOST: "my-laptop" }), { port: 0 });
  assert.deepEqual(listenFrom(4822, { PORT: "4999", HOST: "my-laptop" }), { port: 4822 });
});

test("--named takes an optional label and leaves the other arguments alone", () => {
  assert.deepEqual(namedFlag(["--scenario", "home"]), { on: false, label: undefined, rest: ["--scenario", "home"] });
  assert.deepEqual(namedFlag(["--named", "--scenario", "home"]), {
    on: true,
    label: undefined,
    rest: ["--scenario", "home"],
  });
  assert.deepEqual(namedFlag(["--named", "r6", "--scenario", "home"]), {
    on: true,
    label: "r6",
    rest: ["--scenario", "home"],
  });
  assert.deepEqual(namedFlag(["--scenario", "home", "--check", "--named"]), {
    on: true,
    label: undefined,
    rest: ["--scenario", "home", "--check"],
  });
});

test("--named runs this script through portless run, named from portless.json or <label>.kinbot", () => {
  // Any file stands in for portless's entry: the gate doesn't install the root's devDependencies.
  const cli = path.join(repo, "package.json");
  const plain = namedInvocation(undefined, ["--scenario", "home"], { portlessCli: cli });
  assert.equal(plain.name, "kinbot");
  assert.deepEqual(plain.args.slice(0, 2), [cli, "run"]);
  assert.ok(!plain.args.includes("--name"));
  assert.deepEqual(plain.args.slice(-3), [path.join(repo, "scripts", "fixture.mts"), "--scenario", "home"]);
  const labelled = namedInvocation("r6", [], { portlessCli: cli });
  assert.equal(labelled.name, "r6.kinbot");
  assert.deepEqual(labelled.args.slice(1, 4), ["run", "--name", "r6.kinbot"]);
});

test("a label is a lower-case DNS label, and portless has to be installed", () => {
  for (const label of ["R6", "r 6", "r6.x", "-r6", "r6-", "../x", "r6;rm"])
    assert.throws(
      () => namedInvocation(label, [], { portlessCli: path.join(repo, "package.json") }),
      /not a name/,
      label,
    );
  assert.throws(
    () => namedInvocation(undefined, [], { portlessCli: path.join(repo, "no-such", "cli.js") }),
    /bun install/,
  );
});
