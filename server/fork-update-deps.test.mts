import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { gatewayProbe, serviceControl } from "./fork-update-deps.mts";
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
    "systemctl --user stop threebot.service",
    "systemctl --user start threebot.service",
    "systemctl --user restart threebot.service",
  ]);
});
