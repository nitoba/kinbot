import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { gatewayProbe, READY_TIMEOUT_MS, serviceControl } from "./update-deps.mts";
import { serviceSpec } from "./service.mts";

const listen = (handler: http.RequestListener) =>
  new Promise<{ port: number; close: () => void }>((resolve) => {
    const server = http
      .createServer(handler)
      .listen(0, "127.0.0.1", () =>
        resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }),
      );
  });
const reply = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

test("the probe reads the deep check when the gateway has one", async () => {
  const gateway = await listen((req, res) =>
    req.url === "/api/health/ready"
      ? reply(res, 200, {
          ok: false,
          version: "1.2.0",
          t3: { connected: false, version: null },
          bots: {},
          problems: ["it can't reach T3 Code (x)"],
        })
      : reply(res, 404, {}),
  );
  try {
    assert.deepEqual(await gatewayProbe(gateway.port)(), {
      version: "1.2.0",
      ready: false,
      problems: ["it can't reach T3 Code (x)"],
      t3: { connected: false, version: null },
    });
  } finally {
    gateway.close();
  }
});

test("a version without the deep check is only known to be up", async () => {
  const gateway = await listen((req, res) =>
    req.url === "/api/health" ? reply(res, 200, { ok: true, version: "0.1.29" }) : reply(res, 404, "nope"),
  );
  try {
    assert.deepEqual(await gatewayProbe(gateway.port)(), { version: "0.1.29", ready: null, problems: [], t3: null });
  } finally {
    gateway.close();
  }
});

/** A gateway that is up (the plain check answers) and whose deep check does `ready`. */
const withDeep = (ready: http.RequestListener) =>
  listen((req, res) =>
    req.url === "/api/health/ready"
      ? ready(req, res)
      : req.url === "/api/health"
        ? reply(res, 200, { ok: true, version: "1.2.0" })
        : reply(res, 404, {}),
  );

test("the deep check fails closed: a gateway whose deep check errors is not ready, whatever its plain check says", async () => {
  for (const [name, handler, said, timeoutMs = 10_000] of [
    ["500", (_req, res) => reply(res, 500, { error: "boom" }), /HTTP 500/],
    ["403", (_req, res) => reply(res, 403, { error: "Only this device can ask" }), /HTTP 403/],
    ["503", (_req, res) => reply(res, 503, {}), /HTTP 503/],
    ["a reply that isn't the check's", (_req, res) => reply(res, 200, { hello: "world" }), /can't read/],
    ["no reply in time", () => {}, /didn't answer within/, 500],
  ] as [string, http.RequestListener, RegExp, number?][]) {
    const gateway = await withDeep(handler);
    try {
      const probe = await gatewayProbe(gateway.port, { timeoutMs })();
      assert.equal(probe?.version, "1.2.0", name);
      assert.equal(probe?.ready, false, `${name}: not ready, not "unknown"`);
      assert.match(probe?.problems.join(" ") ?? "", said, name);
    } finally {
      gateway.close();
    }
  }
});

test("only a 404 means the version is too old for the deep check", async () => {
  const gateway = await withDeep((_req, res) => reply(res, 404, "nope"));
  try {
    assert.deepEqual(await gatewayProbe(gateway.port)(), { version: "1.2.0", ready: null, problems: [], t3: null });
  } finally {
    gateway.close();
  }
});

test("a gateway that answers neither check is no answer", async () => {
  const gateway = await listen((_req, res) => reply(res, 500, {}));
  try {
    assert.equal(await gatewayProbe(gateway.port, { timeoutMs: 150 })(), null);
  } finally {
    gateway.close();
  }
});

test("the deep check is given longer than its worst case: T3's config (up to 20 s) and its thread list (12 s)", () => {
  assert.ok(READY_TIMEOUT_MS >= 40_000, String(READY_TIMEOUT_MS));
});

test("nothing listening is no answer", async () => {
  const gateway = await listen((_req, res) => reply(res, 200, {}));
  gateway.close();
  assert.equal(await gatewayProbe(gateway.port, { timeoutMs: 500 })(), null);
});

test("on Linux the service is stopped and started by its systemd unit", async () => {
  const calls: string[] = [];
  const exec = async (command: string, args: string[]) => {
    calls.push(`${command.split("/").pop()} ${args.join(" ")}`);
    return "";
  };
  const control = serviceControl(serviceSpec({ cli: "/x/cli.mjs", home: "/h" }), { platform: "linux", exec });
  await control.stop();
  await control.start();
  await control.restart();
  assert.deepEqual(calls, [
    "systemctl --user stop kinbot.service",
    "systemctl --user start kinbot.service",
    "systemctl --user restart kinbot.service",
  ]);
});

/** A launchctl whose bootout fails with `bootout`, and whose print fails with `print` (or finds a running job). */
const failing = (bootout: Error, print: Error | null) => async (_command: string, args: string[]) => {
  if (args[0] === "bootout") throw bootout;
  if (args[0] === "print" && print) throw print;
  return "\tstate = running\n";
};

// (#85) a rollback stops the service first. On a Mac whose job isn't loaded (an update whose restart failed: when people roll
// back), `launchctl bootout` fails with "3: No such process", and the rollback stopped there. Not loaded is stopped.
test("on macOS a job that isn't loaded is already stopped; any other bootout failure still stops the caller", async () => {
  const spec = serviceSpec({ cli: "/x/cli.mjs", home: "/h" });
  const noSuch = Object.assign(
    new Error("launchctl bootout gui/501/dev.kinbot failed (3): Boot-out failed: 3: No such process"),
    { code: 3 },
  );
  await serviceControl(spec, { platform: "darwin", exec: failing(noSuch, null) }).stop();
  const odd = Object.assign(new Error("launchctl bootout failed (5): Boot-out failed: 5: Input/output error"), {
    code: 5,
  });
  const notFound = Object.assign(new Error('Could not find service "dev.kinbot" in domain for user gui: 501'), {
    code: 113,
  });
  await serviceControl(spec, { platform: "darwin", exec: failing(odd, notFound) }).stop();
  await assert.rejects(
    serviceControl(spec, { platform: "darwin", exec: failing(odd, null) }).stop(),
    /Input\/output error/,
  );
});
