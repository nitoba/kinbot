// (#245) A page's fetch carries its key along when it follows a redirect: one that leaves this origin isn't passed on.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { proxyT3 } from "./t3-proxy.mts";

async function listen(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("a redirect to another port isn't passed on, one that stays here is, and T3 never sees the page's key", async (t) => {
  let key: unknown;
  const upstream = await listen(t, (req, res) => {
    key = req.headers["x-kinbot-key"];
    res.writeHead(302, { location: new URL(req.url!, "http://x").searchParams.get("to")! }).end();
  });
  const base = await listen(t, (req, res) => void proxyT3(req, res, req.url!, { baseUrl: upstream, token: "t" }));
  const ask = async (to: string) => {
    const res = await fetch(`${base}/api/x?to=${encodeURIComponent(to)}`, {
      redirect: "manual",
      headers: { "x-kinbot-key": "k".repeat(43) },
    });
    await res.body?.cancel();
    return res.headers.get("location");
  };
  for (const away of ["http://127.0.0.1:5173/x", "//127.0.0.1:5173/x", "/\\127.0.0.1:5173/x", "http://["])
    assert.equal(await ask(away), null, away);
  assert.equal(await ask("/t3/elsewhere"), "/t3/elsewhere");
  assert.equal(key, undefined);
});
