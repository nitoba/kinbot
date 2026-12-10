// (#178) A bot's page reaches T3 with no file of this machine named in it, and only what the bot may read in it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { localImages, wholePage } from "./t3-tools-page.mts";

function folders(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "page-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = path.join(root, "own");
  mkdirSync(own);
  writeFileSync(path.join(own, "a b.png"), "OWN");
  writeFileSync(path.join(root, "owner.png"), "OWNER");
  symlinkSync(path.join(root, "owner.png"), path.join(own, "link.png"));
  const mayOpen = (file: string) => {
    try {
      return realpathSync(file).startsWith(own + path.sep);
    } catch {
      return false;
    }
  };
  const page = (html: string) => wholePage({ html }, mayOpen);
  return { root, own, mayOpen, page };
}
const OWN = `data:image/png;base64,${Buffer.from("OWN").toString("base64")}`;

test("the bot's own images are put in the page, however they are named", (t) => {
  const { own, page, mayOpen } = folders(t);
  for (const [html, whole] of [
    [`<img src="${own}/a b.png">`, `<img src="${OWN}">`],
    [`<img src='${own}/a%20b.png' alt="/x">`, `<img src='${OWN}' alt="/x">`],
    [`<style>a{background:url(\n ${own}/a%20b.png )}</style>`, `<style>a{background:url(\n ${OWN} )}</style>`],
    [
      `<script>x="/"+'//cdn/x.png'+"https://h/y.png"</script>`,
      `<script>x="/"+'//cdn/x.png'+"https://h/y.png"</script>`,
    ],
  ] as const)
    assert.deepEqual(page(html), { html: whole });
  writeFileSync(path.join(own, "p.html"), `<img src="${own}/a b.png">`);
  assert.deepEqual(wholePage({ path: path.join(own, "p.html") }, mayOpen), { html: `<img src="${OWN}">` });
});

test("an image anywhere else is refused, however it is named: also through a link in the bot's folder", (t) => {
  const { root, own, page, mayOpen } = folders(t);
  const theirs = path.join(root, "owner.png");
  for (const html of [
    `<img src="${theirs}">`,
    `<img src='${theirs}'>`,
    `<img src="${own}/link.png">`,
    `<img src="${own}/../owner.png">`,
    `<img src="${root}/owne%72.png">`,
    `<img src="${root}/owne&#114;.png">`,
    `<style>a{background:url(${theirs})}</style>`,
    `<style>a{background:url(\n\n${theirs}\n)}</style>`,
    `<script>const x = \`${theirs}\`</script>`,
    `<img src="${root}/<!-- " -->owner.png">`,
    `<!-- " --><img src="${theirs}">`,
    `<svg><use href="${root}/owner.svg#part"/></svg>`,
    `<img src="${own}/a b.png"><img src="${theirs}">`,
  ])
    assert.ok("refused" in page(html), html);
  writeFileSync(path.join(own, "p.html"), `<img src="${theirs}">`);
  symlinkSync(theirs, path.join(own, "link.html"));
  for (const name of ["p.html", "link.html", "../owner.png", "none.html"])
    assert.ok("refused" in wholePage({ path: path.join(own, name) }, mayOpen), name);
  assert.ok("refused" in wholePage({}, mayOpen));
  assert.ok("refused" in wholePage({ html: "x", path: path.join(own, "p.html") }, mayOpen));
});

test("a big page with a lot of quotes is read in good time, or refused", (t) => {
  const { page } = folders(t);
  for (const [piece, refused] of [
    [`<i a="/" b='/x'>url( "`, false],
    [`'/<!--`, true],
    [`"/a`, false],
    [`url(/.png#`, false],
    [`"/x.png" `, true],
    [`url(${" ".repeat(50)}`, false],
  ] as const) {
    const html = piece.repeat(Math.ceil(2_000_000 / piece.length));
    const start = Date.now();
    assert.equal("refused" in page(html), refused, piece);
    assert.ok(Date.now() - start < 5_000, `${piece}: ${Date.now() - start} ms`);
  }
  assert.equal(localImages(`url(${"/.png#".repeat(700)} `)?.length, 0);
});
