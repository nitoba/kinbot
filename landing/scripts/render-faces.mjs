// Renders every bot face of the landing as a crisp SVG from the app's own character engine (server/character.mts),
// so the landing shows the same bots as the product, vector, at any size and pixel ratio.
//
// Run: bun scripts/render-faces.mjs         (writes public/assets/faces/{mood}-{shape}.svg,
//                                            public/assets/faces/split/{mood}-{shape}-{base,eyes}.svg)
// Then: bun scripts/split-hero-eyes.mjs      (rasterises the hero's split pair and writes eyes.generated.ts)
//
// The engine only needs a handful of DOM calls, so a tiny DOM stands in for a browser (no Chromium, no linkedom).
// Look = the app's: body fill from the palette, inner shading (rim darkens to the bottom right, soft highlight at the
// top left, web/src/lib/kinbot/faceShade.ts) and a halo of the bot's colour under it (web/src/foundations.css, dark theme).
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Character, RADIUS, VIEW_HALF } from '../../server/character.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public/assets/faces');

// bot colour per shape: the app's palette names (shared/avatar-config.json)
export const SHAPES = {
  sphere: { engine: 'ball', color: '#00C972' },
  squircle: { engine: 'squircle', color: '#1084FE' },
  hex: { engine: 'hex', color: '#FF6700' },
  drop: { engine: 'drop', color: '#FF309B' },
  tablet: { engine: 'tablet', color: '#9159FE' },
};

// the engine state a mood is drawn with (web/src/lib/kinbot/faceMotion.ts: a failed bot sits sad, a waiting one glances)
export const MOODS = {
  idle: 'idle', working: 'working', thinking: 'thinking', waiting: 'curious', happy: 'happy', failed: 'sad',
  sleeping: 'sleeping', excited: 'excited', confused: 'confused', drowsy: 'drowsy', curious: 'curious',
  bored: 'bored', laughing: 'laughing', listening: 'listening', proud: 'proud', sad: 'sad', searching: 'searching',
  shy: 'shy', surprised: 'surprised', suspicious: 'suspicious',
};

// canvas: the framing of the old 160 px renders, so every CSS size keeps meaning the same thing
const CANVAS = 160;
const FACE = 108; // the character's box inside it
const ZOOM = { thinking: 1.6 }; // a folded bot is a small planet: drawn bigger it still reads, and still carries its halo
const CENTER = RADIUS;
// halo of the bot's colour: it has to die out before the canvas edge, or a hard line shows where the image ends
const GLOW = { stops: [[0, 0.62], [0.5, 0.34], [0.78, 0.1], [1, 0]], cy: 84, r: 76 };
const RIM = 0.3; // the app's dark theme says 0.34 / 0.24; the design's renders sit between its dark and light tokens
const HIGHLIGHT = 0.3;

// ---- a DOM just big enough for the engine, faceShade and cutoutEyes ----
class El {
  constructor(tag, doc) { this.tag = tag; this.ownerDocument = doc; this.attrs = new Map(); this.children = []; this.parentNode = null; this.vars = new Map(); this.style = { setProperty: (k, v) => this.vars.set(k, v) }; }
  get id() { return this.attrs.get('id') ?? ''; }
  set id(v) { this.attrs.set('id', String(v)); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); }
  detach() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; } }
  appendChild(child) { child.detach(); child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child, ref) { child.detach(); child.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
  get nextSibling() { const s = this.parentNode?.children ?? []; return s[s.indexOf(this) + 1] ?? null; }
  replaceChildren() { for (const c of this.children) c.parentNode = null; this.children = []; }
  querySelector(tag) { for (const c of this.children) { if (c.tag === tag) return c; const f = c.querySelector(tag); if (f) return f; } return null; }
}
const doc = { createElementNS: (_ns, tag) => new El(tag, doc) };

const f2 = (n) => (Math.round(n * 100) / 100).toString();
const attr = (el, skip = []) => [...el.attrs].filter(([k]) => !skip.includes(k)).map(([k, v]) => ` ${k}="${v}"`).join('');
function ser(el, ink, { drop = () => false } = {}) {
  if (drop(el)) return '';
  const style = el.attrs.get('style');
  let own = attr(el, ['style', 'display']);
  if (style) {
    // faceShade's stops read the app's tokens; bake the dark theme's values
    const m = /stop-color:var\((--face-rim|--face-hi)\);stop-opacity:(\d(?:\.\d+)?)/.exec(style);
    if (m) { const a = (m[1] === '--face-rim' ? RIM : HIGHLIGHT) * Number(m[2]); own += ` stop-color="${m[1] === '--face-rim' ? '#000' : '#fff'}" stop-opacity="${f2(a)}"`; }
  }
  own = own.replaceAll(/var\(--fg, [^)]*\)/g, ink);
  const kids = el.children.map((c) => ser(c, ink, { drop })).join('');
  return `<${el.tag}${own}${kids ? `>${kids}</${el.tag}>` : '/>'}`;
}

// effect nodes the state does not use (r 0 / opacity 0) are not worth shipping
const idle = (el) => ['circle', 'path'].includes(el.tag) && (el.getAttribute('opacity') === '0' || el.getAttribute('r') === '0') && !el.getAttribute('data-keep');
const noPaint = (el) => idle(el) || (el.tag === 'path' && !el.getAttribute('d') && !el.getAttribute('fill'));

/** Build one face. Returns { svg, base, eyes, anchor }: the full face, the body with the eyes left unpainted, the eyes alone. */
export function buildFace(mood, shape) {
  const { engine, color } = SHAPES[shape];
  const size = FACE * (ZOOM[mood] ?? 1);
  const FACE_X = (CANVAS - size) / 2;
  const FACE_Y = (CANVAS - size) / 2;
  const SCALE = size / (VIEW_HALF * 2);
  const id = `f-${mood}-${shape}`;
  const svg = new El('svg', doc);
  const ch = new Character(svg, { shape: engine, state: MOODS[mood], inkFlat: color, eyeColor: '#000', sizePx: size, random: () => 0.5 });
  ch.holdFrame();
  // the engine breathes the thinking dots between 55% and 100%; a still frame reads better at the top of it
  for (const dot of ch.dots) if (Number(dot.getAttribute('opacity')) > 0) dot.setAttribute('opacity', '0.95');
  const { body, eyes } = ch.parts();
  const eyeSet = new Set(eyes);
  const noEyes = (el) => eyeSet.has(el) || noPaint(el);
  const clip = svg.querySelector('clipPath');
  clip.id = id;

  // eyes: where they are, as a share of the canvas (the hero slides them toward the cursor)
  const pts = eyes.flatMap((e) => [...e.getAttribute('d').matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]));
  const px = (x) => FACE_X + size / 2 + (x - CENTER) * SCALE;
  const anchor = pts.length
    ? { cx: +((px(pts.reduce((s, p) => s + p[0], 0) / pts.length) / CANVAS) * 100).toFixed(2), cy: +((px(pts.reduce((s, p) => s + p[1], 0) / pts.length) / CANVAS) * 100).toFixed(2) }
    : null;

  // base = body, rim and highlight with no eyes cut: built before the cutout moves the eyes into a mask
  const defs = svg.querySelector('defs');
  const shade = buildShade(svg, defs, body, id, null);
  const baseInner = tidy(ser(svg, color, { drop: noEyes }));
  // full = same body with the eyes cut out of body and shading
  const cutId = `${id}-eyes`;
  const mask = new El('mask', doc);
  mask.id = cutId;
  for (const [k, v] of Object.entries({ maskUnits: 'userSpaceOnUse', x: -1000, y: -1000, width: 3000, height: 3000 })) mask.setAttribute(k, v);
  const bg = new El('rect', doc);
  for (const [k, v] of Object.entries({ x: -1000, y: -1000, width: 3000, height: 3000, fill: 'white' })) bg.setAttribute(k, v);
  mask.appendChild(bg);
  const eyeD = eyes.map((e) => e.getAttribute('d'));
  for (const e of eyes) { e.setAttribute('fill', 'black'); mask.appendChild(e); }
  defs.appendChild(mask);
  body.setAttribute('mask', `url(#${cutId})`);
  shade.setAttribute('mask', `url(#${cutId})`);
  const fullInner = tidy(ser(svg, color, { drop: noPaint }));

  const vb = svg.getAttribute('viewBox');
  const [vx, vy] = vb.split(' ').map(Number);
  const glow = halo(id, color, ch.clipBody.getAttribute('d'), `translate(${FACE_X} ${FACE_Y}) scale(${f2(SCALE * 1000) / 1000}) translate(${-vx} ${-vy})`);
  const wrap = (inner, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}">${extra}<svg x="${FACE_X}" y="${FACE_Y}" width="${size}" height="${size}" viewBox="${vb}" overflow="visible">${inner.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')}</svg></svg>`;
  const eyesSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}"><svg x="${FACE_X}" y="${FACE_Y}" width="${size}" height="${size}" viewBox="${vb}" overflow="visible">${eyeD.map((d) => `<path d="${d}" fill="#000"/>`).join('')}</svg></svg>`;
  return { svg: wrap(fullInner, glow), base: wrap(baseInner, glow), eyes: eyesSvg, anchor };
}

const tidy = (markup) => markup.replaceAll(/<g[^>]*\/>/g, '');

// The shading faceShade.ts adds, written against the same DOM
function buildShade(svg, defs, body, id, mask) {
  const NS = null;
  const RIMG = { cx: 100, cy: 96, r: 150 };
  const LIGHT = { cx: 82, cy: 70, r: 96 };
  const AREA = { x: -60, y: -60, width: 350, height: 350 };
  const mk = (tag, attrs, parent) => { const e = doc.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent?.appendChild(e); return e; };
  for (const [name, box, token, from, to] of [['rim', RIMG, RIM, 0, 1], ['hi', LIGHT, HIGHLIGHT, 1, 0]]) {
    const g = mk('radialGradient', { id: `${id}-${name}`, gradientUnits: 'userSpaceOnUse', ...box }, defs);
    const stops = name === 'rim' ? [[0.52, 0], [1, 1]] : [[0, 1], [1, 0]];
    for (const [offset, o] of stops) mk('stop', { offset, 'stop-color': name === 'rim' ? '#000' : '#fff', 'stop-opacity': f2(token * o) }, g);
  }
  const shade = mk('g', { 'clip-path': `url(#${id})`, 'pointer-events': 'none' });
  body.parentNode.insertBefore(shade, body.nextSibling);
  for (const name of ['rim', 'hi']) mk('rect', { ...AREA, fill: `url(#${id}-${name})` }, shade);
  return shade;
}

// The halo stops at the body's edge (a mask), so a cut-out eye shows the page, as it does in the app, not the glow behind it.
function halo(id, color, bodyPath, toCanvas) {
  const stops = GLOW.stops.map(([o, a]) => `<stop offset="${o}" stop-color="${color}" stop-opacity="${a}"/>`).join('');
  const cx = CANVAS / 2;
  return `<defs><radialGradient id="${id}-halo" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${GLOW.cy}" r="${GLOW.r}">${stops}</radialGradient><mask id="${id}-outside" maskUnits="userSpaceOnUse" x="0" y="0" width="${CANVAS}" height="${CANVAS}"><rect width="${CANVAS}" height="${CANVAS}" fill="white"/><path transform="${toCanvas}" d="${bodyPath}" fill="black"/></mask></defs><circle cx="${cx}" cy="${GLOW.cy}" r="${GLOW.r}" fill="url(#${id}-halo)" mask="url(#${id}-outside)"/>`;
}

if (import.meta.main) {
  await mkdir(path.join(outDir, 'split'), { recursive: true });
  const anchors = {};
  for (const mood of Object.keys(MOODS)) {
    for (const shape of Object.keys(SHAPES)) {
      const name = `${mood}-${shape}`;
      const { svg, base, eyes, anchor } = buildFace(mood, shape);
      await writeFile(path.join(outDir, `${name}.svg`), svg);
      if (['working-hex', 'waiting-drop', 'happy-sphere', 'failed-tablet'].includes(name)) {
        await writeFile(path.join(outDir, 'split', `${name}-base.svg`), base);
        await writeFile(path.join(outDir, 'split', `${name}-eyes.svg`), eyes);
        anchors[name] = anchor;
      }
    }
  }
  console.log('faces rendered');
}
