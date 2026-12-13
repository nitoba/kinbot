// The halo and inner shading on a bot's face (Guide · Characters): tokenised from the bot's colour, only on faces
// of 24 px and up, inside the character's own outline so they follow its shape and motion.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv<{ Avatar: unknown; GLOW_MIN_SIZE: number }>(
  "face-glow",
  (path) => `export { Avatar } from ${path("components/Avatar.tsx")};
             export { GLOW_MIN_SIZE } from ${path("lib/kinbot/faceBadge.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

const face = (props: Record<string, unknown>) => h(mod.Avatar, { shape: "ball", color: "green", ...props });
const wrapper = () => document.querySelector<HTMLElement>(".kin-face")!;
const layers = () => [...document.querySelectorAll<SVGElement>("svg .kin-shade")];

test("a face of 24 px or more is lit, a smaller one is not", async () => {
  assert.equal(mod.GLOW_MIN_SIZE, 24);
  await env.mount(face({ size: 24 }));
  assert.notEqual(wrapper().getAttribute("data-lit"), null);
  await env.render(face({ size: 23 }));
  assert.equal(wrapper().getAttribute("data-lit"), null, "no glow below 24 px");
  await env.render(face({ size: 48, glow: false }));
  assert.equal(wrapper().getAttribute("data-lit"), null, "a surface can switch it off");
});

test("the halo reads the bot's colour from the face itself", async () => {
  await env.mount(face({ size: 36, color: "blue" }));
  const blue = wrapper().style.getPropertyValue("--face-fill");
  assert.ok(blue, "the bot's colour is a token on the face");
  await env.render(face({ size: 36, color: "orange" }));
  assert.notEqual(wrapper().style.getPropertyValue("--face-fill"), blue, "and follows a colour change");
  await env.render(face({ size: 36, picture: "/photo.png" }));
  assert.ok(wrapper().style.getPropertyValue("--face-fill"), "a photo avatar gets the halo too");
  assert.notEqual(wrapper().getAttribute("data-lit"), null);
});

test("the inner shading sits in the body's outline, under the eyes", async () => {
  await env.mount(face({ size: 48 }));
  const svg = document.querySelector("svg")!;
  const clip = svg.querySelector("clipPath")!;
  const shades = layers();
  assert.equal(shades.length, 1, "one group holds the layers");
  const [shade] = shades;
  const rects = [...shade.querySelectorAll("rect")];
  assert.equal(rects.length, 2, "a rim and a highlight");
  const figure = svg.querySelector("[data-figure]")!;
  const body = figure.firstElementChild!;
  assert.equal(shade.getAttribute("clip-path"), `url(#${clip.id})`, "clipped once by the engine's own body outline");
  assert.equal(shade.getAttribute("mask"), body.getAttribute("mask"), "cut-out eyes stay open through it");
  assert.equal(shade.parentNode, figure, "inside the figure, so it rotates and bobs with the body");
  assert.equal(shade.getAttribute("display"), "none", "hidden until the stylesheet lights the face");
  for (const rect of rects) {
    assert.equal(rect.getAttribute("clip-path"), null, "no clip or mask per layer");
    assert.equal(rect.getAttribute("mask"), null);
    const gradient = svg.querySelector(rect.getAttribute("fill")!.replace(/^url\((#.*)\)$/, "$1"));
    assert.ok(gradient, "its gradient exists in the svg");
  }
  assert.equal(body.nextElementSibling, shade);
  assert.equal(shade.nextElementSibling, figure.lastElementChild, "the eyes are drawn after the shading");
});

test("the shading survives a pose change and has one set of layers", async () => {
  await env.mount(face({ size: 48, state: "idle" }));
  await env.render(face({ size: 48, state: "working" }));
  assert.equal(layers().length, 1);
  assert.equal(layers()[0].querySelectorAll("rect").length, 2);
});

test("every colour is a token: no loose hex in the halo and shading rules", async () => {
  const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
  const section = css.slice(css.indexOf("Faces: halo and inner shading")).replace(/\/\*[\s\S]*?\*\//g, ""); // a comment may name an issue (#305), which is not a colour
  assert.ok(section.includes("--face-glow-a"), "found the section");
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(section), "no hex colour in it");
  for (const token of ["--face-glow-a", "--face-rim", "--face-hi"]) {
    const root = section.slice(section.indexOf(":root"), section.indexOf(".dark"));
    const dark = section.slice(section.indexOf(".dark {"), section.indexOf(".kin-face {"));
    assert.ok(root.includes(token) && dark.includes(token), `${token} is tuned for light and dark`);
  }
});
