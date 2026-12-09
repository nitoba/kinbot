// The guide's inner shading for a character (Guide · Characters): a rim that darkens toward the bottom-right and
// a soft highlight at the top-left, both inside the body's shape. The engine redraws the body every frame and keeps its
// outline in a <clipPath>, so two gradient rects in a group clipped by it (and masked like the body, so cut-out eyes stay
// open) follow the shape and its motion for free: nothing here runs per frame. The colours are foundations.css tokens
// (--face-rim, --face-hi); `.kin-shade` is hidden unless the face is big enough (`[data-lit]`, GLOW_MIN_SIZE).
const NS = "http://www.w3.org/2000/svg";

// The engine draws in a 228.54 box centred on (114.27, 114.27); the rects cover the biggest silhouette (the drop) too.
const RIM = { cx: 100, cy: 96, r: 150 };
const LIGHT = { cx: 82, cy: 70, r: 96 };
const AREA = { x: -60, y: -60, width: 350, height: 350 };

function node(document: Document, tag: string, attrs: Record<string, string | number>, parent?: Element) {
  const el = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  parent?.appendChild(el);
  return el;
}

/** Adds the shading layers after the body, inside the figure, so the eyes (painted ones too) sit above them. */
export function addFaceShade(svg: SVGSVGElement, body: SVGPathElement) {
  const clip = svg.querySelector("clipPath");
  const defs = svg.querySelector("defs");
  const parent = body.parentNode;
  if (!clip?.id || !defs || !parent) return;
  const document = svg.ownerDocument;
  const id = `${clip.id}-shade`;
  const gradient = (name: string, box: typeof RIM, from: [number, string, number], to: [number, string, number]) => {
    const g = node(document, "radialGradient", { id: `${id}-${name}`, gradientUnits: "userSpaceOnUse", ...box }, defs);
    for (const [offset, token, opacity] of [from, to])
      node(document, "stop", { offset, style: `stop-color:var(${token});stop-opacity:${opacity}` }, g);
  };
  gradient("rim", RIM, [0.52, "--face-rim", 0], [1, "--face-rim", 1]);
  gradient("hi", LIGHT, [0, "--face-hi", 1], [1, "--face-hi", 0]);
  const mask = body.getAttribute("mask");
  // One group carries the outline clip and the eye mask for both layers, so each is worked out once a frame, not once
  // per layer. Hidden until foundations.css says the face is big enough; without that stylesheet (the landing page) it stays
  // hidden.
  const shade = node(document, "g", {
    class: "kin-shade",
    "clip-path": `url(#${clip.id})`,
    ...(mask ? { mask } : {}),
    display: "none",
    "pointer-events": "none",
  });
  parent.insertBefore(shade, body.nextSibling);
  for (const name of ["rim", "hi"]) node(document, "rect", { ...AREA, fill: `url(#${id}-${name})` }, shade);
}
