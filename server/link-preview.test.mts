// (#302) Every case the link-preview fetch guards (the list is at the top of link-preview.mts). The servers here listen on
// 127.0.0.1: tests that need to reach them name them through a resolver that says so and a guard that allows only that
// address and port; every refusal test runs with the real, strict rule.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import sharp from "sharp";
import { cleanText, createLinkPreviews, fetchPublic, readMeta, refusal, type Resolver } from "./link-preview.mts";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
const routes = new Map<string, Handler>();
const hits: string[] = [];
let port = 0;
const server = http.createServer((req, res) => {
  hits.push(`${req.headers.host}${req.url}`);
  const handler = routes.get(req.url ?? "");
  if (handler) handler(req, res);
  else {
    res.writeHead(404);
    res.end();
  }
});
before(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<title>Ignored when og:title exists</title>
<meta property="og:title" content="Pousada Arte Colonial &amp; Café">
<meta property="og:description" content="R$ 290 &#183; 7 min a pé">
<meta property="og:site_name" content="pousadaartecolonial.com.br">
<meta property="og:image" content="/foto.png">
</head><body>hello</body></html>`;
const png = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#0a8" } })
  .png()
  .toBuffer();
const html =
  (body: string, extra: Record<string, string> = {}): Handler =>
  (_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...extra });
    res.end(body);
  };
const redirect =
  (to: string | (() => string)): Handler =>
  (_req, res) => {
    res.writeHead(302, { location: typeof to === "string" ? to : to() });
    res.end();
  };

/** "site.example.com" answers 127.0.0.1, which only this guard allows, and only on the test server's port. */
const testResolve: Resolver = async (host) => {
  if (host === "site.example.com" || host === "img.example.com") return [{ address: "127.0.0.1", family: 4 }];
  if (host === "intranet.example.com") return [{ address: "10.0.0.7", family: 4 }];
  if (host === "metadata.example.com") return [{ address: "169.254.169.254", family: 4 }];
  if (host === "mixed.example.com")
    return [
      { address: "93.184.216.34", family: 4 },
      { address: "192.168.1.10", family: 4 },
    ];
  if (host === "mapped.example.com") return [{ address: "::ffff:127.0.0.1", family: 6 }];
  if (host === "ula.example.com") return [{ address: "fd12:3456::1", family: 6 }];
  if (host === "tailnet.example.com") return [{ address: "100.87.1.2", family: 4 }];
  throw new Error("ENOTFOUND");
};
const testGuard = {
  allowAddress: (address: string) => address === "127.0.0.1",
  allowPort: (url: URL) => url.port === String(port),
};
const at = (path: string, host = "site.example.com") => `http://${host}:${port}${path}`;
const page = (url: string, extra: Partial<Parameters<typeof fetchPublic>[1]> = {}) =>
  fetchPublic(url, {
    accept: "text/html",
    types: /^text\/html\b/,
    limit: 64 * 1024,
    resolve: testResolve,
    guard: testGuard,
    partial: true,
    ...extra,
  });

test("only http and https on their own ports, without credentials, are fetched", () => {
  for (const [value, why] of [
    ["file:///etc/passwd", "protocol"],
    ["ftp://example.com/x", "protocol"],
    ["javascript:alert(1)", "protocol"],
    ["data:text/html,hi", "protocol"],
    ["gopher://example.com:70/", "protocol"],
    ["https://user:pass@example.com/", "credentials"],
    ["https://user@example.com/", "credentials"],
    ["https://example.com:8443/", "port"],
    ["http://example.com:22/", "port"],
    ["http://example.com:443/", "port"],
    ["not a url", "address"],
    [`https://example.com/${"a".repeat(2100)}`, "address"],
    ["", "address"],
    [42, "address"],
  ] as const)
    assert.equal(refusal(value), why, String(value).slice(0, 40));
  for (const value of [
    "https://example.com/",
    "http://example.com/a?b=c",
    "https://example.com:443/x",
    "http://news.example.co.uk:80/",
  ])
    assert.equal(refusal(value), null, value);
});

test("loopback, private, link-local, metadata, CGNAT and reserved addresses written in the link are refused", () => {
  for (const value of [
    "http://127.0.0.1/",
    "http://127.1/", // URL writes it 127.0.0.1
    "http://0x7f000001/",
    "http://2130706433/",
    "http://0.0.0.0/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://192.168.0.1/",
    "http://100.100.100.100/", // Tailscale / CGNAT
    "http://169.254.169.254/latest/meta-data/",
    "http://224.0.0.1/",
    "http://255.255.255.255/",
    "http://198.18.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fe80::1]/",
    "http://[fd00::1]/",
    "http://[fd00:ec2::254]/", // AWS's IPv6 metadata
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/", // 169.254.169.254 inside IPv6
    "http://[64:ff9b::a00:1]/", // NAT64 of 10.0.0.1
    "http://[2002:c0a8:101::1]/", // 6to4 of 192.168.1.1
    "http://[ff02::1]/",
  ])
    assert.equal(refusal(value), "private", value);
  assert.equal(refusal("http://93.184.216.34/"), null);
  assert.equal(refusal("http://[2606:2800:220:1:248:1893:25c8:1946]/"), null);
});

test("names that only exist on the home network, and the metadata service's names, are refused before any lookup", () => {
  for (const value of [
    "http://localhost/",
    "http://LOCALHOST./",
    "http://app.localhost/",
    "http://printer.local/",
    "http://nas.lan/",
    "http://router.home/",
    "http://db.internal/",
    "http://wiki.corp/",
    "http://box.home.arpa/",
    "http://intranet/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://metadata/",
    "http://instance-data/",
    "http://x.test/",
  ])
    assert.equal(refusal(value), "private", value);
});

test("a name is judged by every address of its DNS answer", async () => {
  const preview = createLinkPreviews({ resolve: testResolve }); // the strict rule
  for (const host of [
    "intranet.example.com", // 10/8
    "metadata.example.com", // 169.254.169.254
    "mixed.example.com", // one public, one private: refused
    "mapped.example.com", // ::ffff:127.0.0.1
    "ula.example.com", // fc00::/7
    "tailnet.example.com", // 100.64/10
    "site.example.com", // 127.0.0.1
    "nowhere.example.com", // no answer
  ])
    assert.equal(await preview.preview(`https://${host}/`), null, host);
  assert.equal(hits.length, 0, "nothing reached any server");
});

test("a name that answers public first and private second can't connect to the private one (rebinding)", async () => {
  let calls = 0;
  const flipping: Resolver = async () =>
    ++calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "127.0.0.2", family: 4 }];
  routes.set("/rebind", html(PAGE.replace("/foto.png", at("/rebind.png"))));
  routes.set("/rebind.png", (_req, res) => {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(png);
  });
  const result = await createLinkPreviews({ resolve: flipping, guard: testGuard }).preview(at("/rebind"));
  assert.ok(result, "the page itself passed");
  assert.equal(result.image, false, "the picture's connection was judged again, at connect time, and refused");
  assert.equal(calls, 2, "each connection asked the guard");
  assert.ok(!hits.some((hit) => hit.endsWith("/rebind.png")), "the picture was never fetched");
});

test("every redirect is judged again", async () => {
  routes.set("/to-private-ip", redirect("http://10.0.0.1/admin"));
  routes.set("/to-loopback-name", redirect("http://localhost/"));
  routes.set("/to-metadata", redirect("http://169.254.169.254/latest/meta-data/"));
  routes.set("/to-mapped", redirect("http://[::ffff:7f00:1]/"));
  routes.set(
    "/to-private-dns",
    redirect(() => at("/", "intranet.example.com")),
  );
  routes.set("/to-file", redirect("file:///etc/passwd"));
  routes.set(
    "/to-credentials",
    redirect(() => `http://a:b@site.example.com:${port}/ok`),
  );
  routes.set("/to-other-port", redirect("http://site.example.com:1/"));
  for (const path of [
    "/to-private-ip",
    "/to-loopback-name",
    "/to-metadata",
    "/to-mapped",
    "/to-private-dns",
    "/to-file",
    "/to-credentials",
    "/to-other-port",
  ])
    assert.equal(await page(at(path)), null, path);
  routes.set("/ok", html(PAGE));
  routes.set("/hop", redirect("/ok"));
  const followed = await page(at("/hop"));
  assert.equal(followed?.url.pathname, "/ok", "a redirect to an allowed address is followed");
});

test("at most three redirects", async () => {
  for (let n = 0; n < 5; n++) routes.set(`/chain${n}`, redirect(`/chain${n + 1}`));
  routes.set("/chain5", html(PAGE));
  routes.set("/short0", redirect("/short1"));
  routes.set("/short1", redirect("/short2"));
  routes.set("/short2", redirect("/short3"));
  routes.set("/short3", html(PAGE));
  assert.equal(await page(at("/chain0")), null);
  assert.ok(await page(at("/short0")), "three are fine");
});

test("only HTML pages and raster pictures: never SVG, scripts or anything else", async () => {
  routes.set("/json", (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  routes.set("/untyped", (_req, res) => res.end(PAGE));
  routes.set("/svg-page", html(PAGE.replace("/foto.png", "/pic.svg")));
  routes.set("/pic.svg", (_req, res) => {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
  });
  routes.set("/png-as-html", html(PAGE.replace("/foto.png", "/disguised.png")));
  routes.set("/disguised.png", html("<script>alert(1)</script>"));
  const previews = createLinkPreviews({ resolve: testResolve, guard: testGuard });
  assert.equal(await page(at("/json")), null);
  assert.equal(await page(at("/untyped")), null);
  assert.equal((await previews.preview(at("/svg-page")))?.image, false);
  assert.equal((await previews.preview(at("/png-as-html")))?.image, false);
});

test("a page is read up to its limit, a picture over its limit is dropped, and a gzip bomb stops at the limit", async () => {
  routes.set("/huge", html(PAGE + "x".repeat(200_000)));
  const cut = await page(at("/huge"), { limit: 4096 });
  assert.ok(cut && cut.bytes.length <= 4096 && cut.truncated);
  assert.match(cut.bytes.toString(), /og:title/);
  routes.set("/bomb", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
    res.end(zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024, 0x61)));
  });
  const bomb = await page(at("/bomb"), { limit: 8192 });
  assert.ok(bomb && bomb.bytes.length <= 8192, "unpacked no further than the limit");
  routes.set("/big.png", (_req, res) => {
    res.writeHead(200, { "content-type": "image/png", "content-length": String(10 * 1024 * 1024) });
    res.end();
  });
  assert.equal(
    await fetchPublic(at("/big.png"), {
      accept: "image/*",
      types: /^image\/png/,
      limit: 1024,
      resolve: testResolve,
      guard: testGuard,
    }),
    null,
  );
  routes.set("/odd-encoding", html(PAGE, { "content-encoding": "compress" }));
  assert.equal(await page(at("/odd-encoding")), null);
});

test("a server that never answers gives up at the time limit", async () => {
  routes.set("/slow", () => {
    /* never answers */
  });
  const started = Date.now();
  assert.equal(await page(at("/slow"), { timeoutMs: 300 }), null);
  assert.ok(Date.now() - started < 3000);
  routes.set("/dribble", (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.write("<html>");
    /* and nothing more */
  });
  assert.equal(await page(at("/dribble"), { timeoutMs: 300, partial: false }), null);
});

test("the card: Open Graph words, a picture drawn again as WebP, the site; cached, and the failures too", async () => {
  routes.set("/pousada", html(PAGE));
  routes.set("/foto.png", (_req, res) => {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(png);
  });
  let clock = 1_000_000;
  const previews = createLinkPreviews({ resolve: testResolve, guard: testGuard, now: () => clock });
  const start = hits.length;
  const card = await previews.preview(at("/pousada"));
  assert.deepEqual(card, {
    url: at("/pousada"),
    site: "site.example.com", // where the link goes, not what the page calls itself
    title: "Pousada Arte Colonial & Café",
    description: "R$ 290 · 7 min a pé",
    image: true,
  });
  const image = await previews.image(at("/pousada"));
  const info = await sharp(image!).metadata();
  assert.equal(info.format, "webp");
  assert.ok(info.width! <= 480 && info.height! <= 480);
  assert.equal(hits.length - start, 2, "the page and its picture, once each");
  await previews.preview(at("/pousada"));
  assert.equal(hits.length - start, 2, "the second ask is answered from the cache");
  routes.set("/gone", (_req, res) => {
    res.writeHead(500);
    res.end();
  });
  assert.equal(await previews.preview(at("/gone")), null);
  const failed = hits.length;
  assert.equal(await previews.preview(at("/gone")), null);
  assert.equal(hits.length, failed, "a failure is kept too");
  clock += 31 * 60_000;
  await previews.preview(at("/gone"));
  assert.equal(hits.length, failed + 1, "and asked again after 30 minutes");
});

test("a page that says nothing about itself is no card", async () => {
  routes.set("/bare", html("<html><body>nothing</body></html>"));
  assert.equal(await createLinkPreviews({ resolve: testResolve, guard: testGuard }).preview(at("/bare")), null);
});

test("what a page says is plain text: entities decoded, tags, control and direction characters taken out, cut", () => {
  assert.equal(cleanText("Ol&aacute; <b>mundo</b>‮&#x202E;evil\u0007", 100), "Ol&aacute; mundo evil");
  assert.equal(cleanText("a".repeat(300), 10), `${"a".repeat(9)}…`);
  const meta = readMeta(
    `<meta name="description" content='Plain'><meta property="og:image" content="javascript:alert(1)"><title>T &lt;3</title>`,
    new URL("https://example.com/a/"),
  );
  assert.equal(meta.title, "T <3");
  assert.equal(meta.description, "Plain");
  assert.equal(meta.image, null, "a picture address that isn't http(s) is dropped");
  const relative = readMeta(`<meta property="og:image" content="../img/x.jpg">`, new URL("https://example.com/a/b/"));
  assert.equal(relative.image?.href, "https://example.com/a/img/x.jpg");
});
