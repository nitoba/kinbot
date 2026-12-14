// (#306) An organization's SVG logo is rewritten from an allowlist: what scripts, loads or links goes, the drawing stays,
// and a hostile file costs one linear scan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readLogo } from "./organization-routes.mts";
import { sanitizeSvg } from "./svg-logo.mts";

const wrap = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10">${inner}</svg>`;

test("a plain drawing is kept, with its gradient, clip and text", () => {
  const svg = sanitizeSvg(
    `<?xml version="1.0" encoding="UTF-8"?>\n<!-- made by hand -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n` +
      wrap(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>' +
          '<rect width="10" height="10" fill="url(#g)"/><use xlink:href="#g"/><text x="1">A &amp; B &#233;</text>',
      ),
  );
  assert.equal(
    svg,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>' +
      '<rect width="10" height="10" fill="url(#g)"/><use href="#g"/><text x="1">A &amp; B é</text></svg>',
  );
});

test("what scripts, loads or links is dropped", () => {
  const cases: Record<string, string> = {
    "namespaced script": '<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>',
    "plain script": "<script>alert(1)</script>",
    "an entity-spelled javascript: link": '<a href="&#106;avascript:alert(1)"><rect width="1" height="1"/></a>',
    "an entity-spelled href on use": '<use href="&#106;avascript:alert(1)"/>',
    "an external image": '<image href="https://example.com/x.png"/>',
    "a data: use": '<use href="data:image/svg+xml;base64,PHN2Zy8+"/>',
    "a style url()": "<style>rect { fill: url(https://example.com/x) }</style>",
    "a style import": "<style>@import 'https://example.com/x.css';</style>",
    "an escaped style url": "<style>rect { background: u\\72l(https://example.com/x) }</style>",
    "a style attribute url": "<rect style=\"fill:url( 'https://example.com/x' )\"/>",
    "an attribute url": '<rect fill="url(https://example.com/x#a)"/>',
    "a handler": '<rect onload="alert(1)" onclick="alert(1)"/>',
    foreignObject: "<foreignObject><div xmlns='http://www.w3.org/1999/xhtml'>x</div></foreignObject>",
    animation: '<set attributeName="href" to="javascript:alert(1)"/>',
    "an xml-stylesheet": '<?xml-stylesheet href="https://example.com/x.css"?>',
    "a filter image": '<filter><feImage href="https://example.com/x.png"/></filter>',
  };
  for (const [name, inner] of Object.entries(cases)) {
    const svg = sanitizeSvg(wrap(inner));
    assert.ok(svg !== null, `${name}: still an SVG`);
    const body = svg!.replace(' xmlns="http://www.w3.org/2000/svg"', "");
    assert.doesNotMatch(
      body,
      /script|javascript|https?:|data:|onload|onclick|@import|foreignObject|<image|<set|<a\b|\\/i,
      name,
    );
  }
});

test("what an SVG can't be is refused", () => {
  for (const bad of [
    "<html><svg></svg></html>",
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg>&x;</svg>',
    "<svg><text>&nbsp;</text></svg>",
    "<svg><rect></svg>",
    "<svg><rect width=1/></svg>",
    "<svg></svg><script>alert(1)</script>",
    "just text",
  ])
    assert.equal(sanitizeSvg(bad), null, bad);
  assert.equal(
    readLogo(Buffer.from("<svg><foreignObject/></svg>"))?.bytes.toString(),
    '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  );
});

test("a hostile file costs one linear scan", () => {
  const inputs = [
    "<!---->".repeat(25) + "x",
    "<!---->".repeat(300_000) + "x",
    "<!--".repeat(500_000),
    "<svg>" + "<!--".repeat(400_000),
    "<svg>" + "&".repeat(1_000_000),
    "<svg>" + "<g>".repeat(100_000),
    "<svg>" + "<rect/>".repeat(250_000) + "</svg>",
    '<svg><rect a="' + "a".repeat(1_900_000),
  ];
  for (const input of inputs) {
    const started = performance.now();
    sanitizeSvg(input);
    const took = performance.now() - started;
    assert.ok(took < 1500, `${input.slice(0, 20)}… took ${Math.round(took)} ms`);
  }
});
