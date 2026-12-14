// Tailscale refuses Serve changes to anyone but root and its operator. That refusal becomes one typed reason with the
// command the owner runs; every other failure stays as Tailscale said it.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  createAccessStore,
  createRemoteAccess,
  createTailscale,
  operatorRefusal,
  type TailscaleControl,
} from "./remote-access.mts";

// What `tailscale serve` printed on Linux for a user who isn't its operator.
const DENIED = [
  "sending serve config: Access denied: serve config denied",
  "",
  "Use 'sudo tailscale serve --bg --https=443 http://127.0.0.1:3781'.",
  "To not require root, use 'sudo tailscale set --operator=$USER' once.",
].join("\n");
const failed = (stderr: string) =>
  Object.assign(new Error(`/usr/bin/tailscale serve failed (1): ${stderr}`), { code: 1, stderr });

test("the refusal names the command with the real user", () => {
  const out = operatorRefusal(failed(DENIED), "ana");
  assert.equal(out?.code, "needs-operator");
  assert.equal(out?.status, 409);
  assert.equal(out?.command, "sudo tailscale set --operator=ana");
  assert.match(out!.message, /sudo tailscale set --operator=ana$/);
});

test("other failures are left alone, access refusals without the operator hint included", () => {
  assert.equal(operatorRefusal(failed("listener already exists for port 443"), "ana"), null);
  assert.equal(operatorRefusal(failed("Access denied: serve config denied"), "ana"), null);
  assert.equal(operatorRefusal(new Error("spawn tailscale ENOENT"), "ana"), null);
});

test("every change to Serve reports it, and nothing else is rewritten", async () => {
  let stderr = DENIED;
  const ts = createTailscale({ bin: "/usr/bin/tailscale", exec: async () => Promise.reject(failed(stderr)) });
  const command = `sudo tailscale set --operator=${userInfo().username}`;
  const changes = [
    () => ts.serve(443, "http://127.0.0.1:3781"),
    () => ts.unserve(443),
    () => ts.serveService("svc:kinbot", 443, "http://127.0.0.1:3781"),
    () => ts.clearService("svc:kinbot"),
  ];
  for (const change of changes) await assert.rejects(change, { code: "needs-operator", command });
  stderr = "something else broke";
  for (const change of changes) await assert.rejects(change, { stderr: "something else broke", code: 1 });
});

test("turning Tailscale on or sharing an address carries the reason out, and saves nothing", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tb-operator-"));
  const real = createTailscale({ bin: "/usr/bin/tailscale", exec: async () => Promise.reject(failed(DENIED)) });
  const tailscale: TailscaleControl = {
    ...real,
    status: async () => ({
      installed: true,
      running: true,
      https: true,
      tagged: true,
      login: "me@example.com",
      dnsName: "box.tail1.ts.net",
    }),
    serveConfig: async () => ({}),
  };
  const store = createAccessStore(path.join(dir, "access.json"));
  const access = createRemoteAccess({
    store,
    home: dir,
    localPort: 3780,
    exposure: { tailnetPort: 3781, tailnetUsers: new Set<string>() },
    openTailnet: async () => {},
    closeTailnet: async () => {},
    tailscale,
    log: {},
  });
  await assert.rejects(access.tailscaleOn(), { code: "needs-operator" });
  assert.equal((await store.read()).tailscale, undefined);
  await store.update({ tailscale: { enabled: true, port: 3781, httpsPort: 443, users: ["me@example.com"] } });
  await assert.rejects(access.enableTailscaleService(), { code: "needs-operator", status: 409 });
  assert.equal((await store.read()).tailscaleService, undefined);
});
