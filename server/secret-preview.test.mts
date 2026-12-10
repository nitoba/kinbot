// (#180) A file's preview: masked, never blank and never cut without saying so. A large text stops at the cap with a header the page reads; a
// large page (HTML) is whole up to its own cap, and past it is refused instead of broken.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { splitSecretMarks } from "../shared/secret-mark.mts";
import { createMasker } from "./secret-mask.mts";
import { PREVIEW_CUT_HEADER, PREVIEW_HEADER, proxyT3 } from "./t3-proxy.mts";

const TOKEN = `ghp_${"Q7xZ2kLm9P".repeat(3)}abcdef`;
const MB = 1024 * 1024;
const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
async function preview(file: string, kind: "text" | "page") {
  const t3 = http.createServer((_req, res) => (res.writeHead(200, { "content-type": "text/plain" }), res.end(file)));
  const target = { baseUrl: `http://127.0.0.1:${await listen(t3)}`, token: "t" };
  const gateway = http.createServer(
    (req, res) => void proxyT3(req, res, "/api/assets/abc", target, { mask: createMasker() }),
  );
  const port = await listen(gateway);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/x`, { headers: { [PREVIEW_HEADER]: kind } });
    return { status: res.status, cut: res.headers.get(PREVIEW_CUT_HEADER) !== null, text: await res.text() };
  } finally {
    for (const server of [gateway, t3]) {
      server.close();
      server.closeAllConnections();
    }
  }
}

test("a file under the cap is whole and says nothing", async () => {
  const file = `chave: ${TOKEN}\nação\n`;
  const shown = await preview(file, "text");
  assert.equal(shown.cut, false);
  assert.ok(splitSecretMarks(shown.text).some((part) => "secret" in part) && shown.text.endsWith("\nação\n"));
});

test("a large text is cut and says so, whether it has lines or not", async () => {
  const lines = await preview("uma linha qualquer com ação\n".repeat(200_000), "text");
  assert.ok(lines.cut && lines.text.endsWith("ação\n") && lines.text.length > 3 * MB);
  // One line of 5 MB: up to the cap, not blank, and no character cut in two.
  const one = await preview("ação ".repeat(MB), "text");
  assert.ok(one.cut && Buffer.byteLength(one.text) > 4 * MB - 16 && !one.text.includes("�"));
  // A token across the cap shows no piece of itself.
  const across = await preview(`${"x".repeat(4 * MB - 15)} ${TOKEN} ${"y".repeat(MB)}`, "text");
  assert.ok(across.cut && across.text.length > 4 * MB - 32 && !across.text.includes("ghp_Q7"), across.text.slice(-40));
});

test("a page is never cut: whole when large, refused when far too large", async () => {
  const html = `<!doctype html><p>${TOKEN}</p><img src="data:image/png;base64,${"iVBO".repeat((5 * MB) / 4)}"><p>fim</p>`;
  const large = await preview(html, "page");
  assert.ok(large.status === 200 && !large.cut && large.text.endsWith("<p>fim</p>") && !large.text.includes(TOKEN));
  assert.ok(large.text.length > 5 * MB);
  const huge = await preview("x".repeat(33 * MB), "page");
  assert.equal(huge.status, 413);
  assert.ok(huge.cut);
});
