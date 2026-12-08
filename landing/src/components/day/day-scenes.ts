import { gsap } from 'gsap';
import { SplitText } from 'gsap/SplitText';

gsap.registerPlugin(SplitText);

/**
 * The choreography of each beat. Every function returns a timeline that is scrubbed by scroll
 * (never played), so each one is a pure picture of "how far along the entrance is".
 *
 * `enter` is 0.8 long and its last frame is the design's static composition for that stop.
 * `exit` is 0.42 long and takes the beat away with a little depth.
 */

export const ENTER = 0.8;
export const EXIT = 0.42;

/** Sideways travel of a scene's card: the day flows left to right, like the clock's progress. */
export const DRIFT = 52;

type Tl = gsap.core.Timeline;

export interface BeatText {
  titleLines: Element[];
  bodyLines: Element[];
}

export interface Prepared {
  text: BeatText;
  restore: () => void;
}

/* ---------- text: masked line reveals, typing ---------- */

function splitLines(el: Element | null): { lines: Element[]; revert: () => void } {
  if (!el || !(el as HTMLElement).getClientRects().length) return { lines: [], revert: () => {} };
  const split = SplitText.create(el as HTMLElement, { type: 'lines', mask: 'lines', linesClass: 'dy-line' });
  return { lines: split.lines as Element[], revert: () => split.revert() };
}

export function prepareBeat(beat: HTMLElement): Prepared {
  const title = splitLines(beat.querySelector('.dy-beat-title'));
  const bodyVisible = Array.from(beat.querySelectorAll<HTMLElement>('.dy-beat-body > span')).find(
    (span) => span.getClientRects().length > 0,
  );
  const body = splitLines(bodyVisible ?? null);
  return {
    text: { titleLines: title.lines, bodyLines: body.lines },
    restore: () => {
      title.revert();
      body.revert();
    },
  };
}

interface TypedLine {
  el: HTMLElement;
  full: string;
  typed: HTMLElement;
  rest: HTMLElement;
}

/** Swap each `[data-type]` line for: the full text (screen readers) + a visible typed/untyped pair. */
export function prepareTyping(beat: HTMLElement): { lines: TypedLine[]; restore: () => void } {
  const lines: TypedLine[] = [];
  beat.querySelectorAll<HTMLElement>('[data-type]').forEach((el) => {
    const full = (el.textContent ?? '').trim();
    el.dataset.full = full;
    el.textContent = '';
    const sr = document.createElement('span');
    sr.className = 'dy-sr';
    sr.textContent = full;
    const view = document.createElement('span');
    view.setAttribute('aria-hidden', 'true');
    const typed = document.createElement('span');
    const rest = document.createElement('span');
    rest.className = 'dy-untyped';
    rest.textContent = full;
    view.append(typed, rest);
    el.append(sr, view);
    lines.push({ el, full, typed, rest });
  });
  return {
    lines,
    restore: () => {
      lines.forEach(({ el, full }) => {
        el.textContent = full;
        el.classList.remove('is-typing');
        delete el.dataset.full;
      });
    },
  };
}

function typeLine(tl: Tl, line: TypedLine, at: number, duration: number) {
  const proxy = { n: 0 };
  let shown = 0;
  tl.to(
    proxy,
    {
      n: line.full.length,
      duration,
      ease: 'none',
      onUpdate: () => {
        const k = Math.round(proxy.n);
        if (k === shown) return;
        shown = k;
        line.typed.textContent = line.full.slice(0, k);
        line.rest.textContent = line.full.slice(k);
        line.el.classList.toggle('is-typing', k > 0 && k < line.full.length);
      },
    },
    at,
  );
}

/* ---------- the shared entrance and exit ---------- */

export type EnterKind = 'pin' | 'intro' | 'flow';

export interface TravelOptions {
  /** Sideways travel in px; 0 when the next scene grows out of this one (the bill). */
  drift?: number;
}

export interface EnterOptions extends TravelOptions {
  /** The beat this one follows, so a shared element can grow out of it. */
  prev?: HTMLElement | null;
}

/** How each card arrives. Opacity has its own tween so the two cards always cross without a hole (transform and opacity only, no blur: DESIGN.md). */
const FRAME_FROM: Record<string, gsap.TweenVars> = {
  brief: { y: 24, scale: 0.97 },
  approval: { y: 24, scale: 0.97 },
  room: { y: 44, scale: 0.9 },
  phone: { y: 30, scale: 0.97 },
  sleep: { y: 18, scale: 0.97 },
};

function sceneOf(beat: HTMLElement) {
  return (['brief', 'approval', 'room', 'phone', 'sleep'].find((name) => beat.classList.contains(`dy-beat-${name}`)) ?? 'brief');
}

export function buildEnter(beat: HTMLElement, text: BeatText, typing: TypedLine[], kind: EnterKind, options: EnterOptions = {}): Tl {
  const tl = gsap.timeline({ defaults: { ease: 'power2.out' } });
  const q = gsap.utils.selector(beat);
  const visual = beat.querySelector('.dy-visual');
  const scene = sceneOf(beat);
  const drift = options.drift ?? DRIFT;

  // the card: a rise from a little to the right, fading in under the card that leaves (stacked beats on small screens just rise)
  if (visual && kind === 'flow') {
    tl.fromTo(visual, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.38 }, 0);
  } else if (visual) {
    const from = { ...FRAME_FROM[scene], x: drift };
    const to: gsap.TweenVars = { x: 0, y: 0, scale: 1, rotationX: 0, duration: 0.7, ease: 'power3.out' };
    tl.fromTo(visual, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3, ease: 'none' }, 0);
    tl.fromTo(visual, from, to, 0);
  }

  // the left column: a masked line reveal, then the chips
  tl.fromTo(q('.dy-time-in'), { yPercent: 115 }, { yPercent: 0, duration: 0.3, ease: 'power3.out' }, 0.02);
  tl.fromTo(q('.dy-who'), { opacity: 0, x: -10 }, { opacity: 1, x: 0, duration: 0.3 }, 0.07);
  if (text.titleLines.length) {
    tl.fromTo(text.titleLines, { yPercent: 118 }, { yPercent: 0, duration: 0.36, ease: 'power3.out', stagger: 0.06 }, 0.12);
  }
  if (text.bodyLines.length) {
    tl.fromTo(text.bodyLines, { yPercent: 118 }, { yPercent: 0, duration: 0.34, ease: 'power3.out', stagger: 0.045 }, 0.22);
  }
  tl.fromTo(
    q('.dy-chip'),
    { opacity: 0, y: 12, scale: 0.96 },
    { opacity: 1, y: 0, scale: 1, duration: 0.28, stagger: 0.07, ease: 'back.out(1.6)' },
    0.4,
  );

  if (scene === 'brief') briefIn(tl, q, typing, kind === 'intro');
  else if (scene === 'approval') approvalIn(tl, q, beat, options.prev ?? null);
  else if (scene === 'phone') phoneIn(tl, q);
  else if (scene === 'sleep') sleepIn(tl, q);

  // pad to the full length so every entrance ends exactly on its stop
  if (tl.duration() < ENTER) tl.to({}, { duration: ENTER - tl.duration() });
  return tl;
}

export function buildExit(beat: HTMLElement, text: BeatText, options: TravelOptions = {}): Tl {
  const tl = gsap.timeline({ defaults: { ease: 'power2.in' } });
  const q = gsap.utils.selector(beat);
  const visual = beat.querySelector('.dy-visual');
  const drift = options.drift ?? DRIFT;
  if (visual) {
    tl.fromTo(visual, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.32, ease: 'none', immediateRender: false }, 0.02);
    tl.fromTo(
      visual,
      { x: 0, y: 0, scale: 1, rotationX: 0 },
      { x: -drift * 0.8, y: -10, scale: 0.95, rotationX: 0, duration: 0.4, ease: 'power2.in', immediateRender: false },
      0,
    );
  }
  // the brief lights up the line the next card will grow out of
  const glow = q('.dy-item-glow')[1];
  if (glow) {
    tl.fromTo(glow, { opacity: 0, scaleX: 0.7 }, { opacity: 1, scaleX: 1, duration: 0.2, ease: 'power2.out', immediateRender: false }, 0);
  }
  tl.fromTo(q('.dy-time-in'), { yPercent: 0 }, { yPercent: -115, duration: 0.2, immediateRender: false }, 0);
  tl.fromTo(q('.dy-who'), { opacity: 1 }, { opacity: 0, duration: 0.16, immediateRender: false }, 0);
  if (text.titleLines.length) {
    tl.fromTo(text.titleLines, { yPercent: 0 }, { yPercent: -118, duration: 0.22, stagger: 0.03, immediateRender: false }, 0);
  }
  if (text.bodyLines.length) {
    tl.fromTo(text.bodyLines, { yPercent: 0 }, { yPercent: -118, duration: 0.2, stagger: 0.02, immediateRender: false }, 0.04);
  }
  tl.fromTo(q('.dy-chip'), { opacity: 1 }, { opacity: 0, duration: 0.16, immediateRender: false }, 0.02);
  if (tl.duration() < EXIT) tl.to({}, { duration: EXIT - tl.duration() });
  return tl;
}

/* ---------- 08:00 · the brief writes itself ---------- */

function briefIn(tl: Tl, q: (s: string) => Element[], typing: TypedLine[], intro: boolean) {
  const start = intro ? 0.1 : 0.3;
  const per = intro ? 0.0019 : 0.0021;
  let at = start;
  typing.forEach((line, index) => {
    const duration = Math.max(0.05, line.full.length * per * (index === 0 ? 1.25 : 1));
    const item = line.el.closest('.dy-item');
    if (item) tl.fromTo(item.querySelector('.dy-bullet'), { scale: 0 }, { scale: 1, duration: 0.08, ease: 'back.out(3)' }, at);
    typeLine(tl, line, at, duration);
    at += duration + 0.025;
  });
  tl.fromTo(
    q('.dy-memory'),
    { autoAlpha: 0, y: 14, scale: 0.94 },
    { autoAlpha: 1, y: 0, scale: 1, duration: 0.26, ease: 'back.out(2)' },
    Math.min(at, ENTER - 0.26),
  );
  tl.fromTo(
    q('.dy-render'),
    { autoAlpha: 0, y: 52, scale: 0.88, rotation: -5 },
    { autoAlpha: 1, y: 0, scale: 1, rotation: 0, duration: 0.4, ease: 'back.out(1.7)' },
    Math.min(at - 0.06, ENTER - 0.4),
  );
}

/* ---------- 11:20 · the bill grows into the approval card, Needs you pops ---------- */

/** Centre of an element in the scene's own 828 x 480 units (layout only, so it never depends on a transform in flight). */
function sceneCentre(el: HTMLElement, scene: HTMLElement) {
  let x = el.offsetWidth / 2;
  let y = el.offsetHeight / 2;
  let node: HTMLElement | null = el;
  while (node && node !== scene) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return node ? { x, y } : null;
}

/** "The electricity bill ... Lia has it." in the brief is the second item; the card grows out of that very line. */
function billOrigin(beat: HTMLElement, prev: HTMLElement | null) {
  const main = beat.querySelector<HTMLElement>('.dy-appr-main');
  const line = prev?.querySelectorAll<HTMLElement>('.dy-item')[1];
  const from = line?.querySelector<HTMLElement>('.dy-item-text') ?? line;
  const sceneA = prev?.querySelector<HTMLElement>('.dy-scene');
  const sceneB = beat.querySelector<HTMLElement>('.dy-scene');
  if (!main || !from || !sceneA || !sceneB || !main.offsetWidth) return null;
  const a = sceneCentre(from, sceneA);
  const b = sceneCentre(main, sceneB);
  if (!a || !b) return null;
  return { x: a.x - b.x, y: a.y - b.y, sx: Math.min(1, from.offsetWidth / main.offsetWidth + 0.1), sy: Math.min(1, from.offsetHeight / main.offsetHeight + 0.02) };
}

function approvalIn(tl: Tl, q: (s: string) => Element[], beat: HTMLElement, prev: HTMLElement | null) {
  const main = q('.dy-appr-main');
  const origin = billOrigin(beat, prev);
  if (origin) {
    // a thin pill on the bill's line appears where the highlight was, then opens into the whole card, with a little overshoot
    tl.fromTo(main, { opacity: 0 }, { opacity: 1, duration: 0.05, ease: 'none' }, 0.08);
    tl.fromTo(
      main,
      { x: origin.x, y: origin.y, scaleX: origin.sx, scaleY: origin.sy, transformOrigin: '50% 50%' },
      { x: 0, y: 0, scaleX: 1, scaleY: 1, duration: 0.62, ease: 'back.out(1.1)' },
      0.08,
    );
  } else {
    tl.fromTo(main, { opacity: 0 }, { opacity: 1, duration: 0.16, ease: 'none' }, 0.1);
    tl.fromTo(main, { y: 46 }, { y: 0, duration: 0.44, ease: 'back.out(1.4)' }, 0.2);
  }
  tl.fromTo(q('.dy-needs-head'), { opacity: 0, x: -10 }, { opacity: 1, x: 0, duration: 0.24 }, 0.36);
  tl.fromTo(q('.dy-needs-count'), { scale: 0 }, { scale: 1, duration: 0.24, ease: 'back.out(3.2)' }, 0.5);
  tl.fromTo(q('.dy-needs-fx'), { opacity: 0, x: 30 }, { opacity: 1, x: 0, duration: 0.34, ease: 'back.out(1.2)' }, 0.42);
  tl.fromTo(q('.dy-quiet'), { opacity: 0, x: 14 }, { opacity: 0.75, x: 0, duration: 0.24, stagger: 0.06 }, 0.52);
  tl.fromTo(q('.dy-needs-note'), { opacity: 0 }, { opacity: 1, duration: 0.2 }, 0.66);
  tl.fromTo(
    q('.dy-appr-tip-slot'),
    { opacity: 0, y: 16, scale: 0.9 },
    { opacity: 1, y: 0, scale: 1, duration: 0.3, ease: 'back.out(2.2)' },
    0.5,
  );
}

/* ---------- 18:00 · the phone slides up, the notification drops ---------- */

function phoneIn(tl: Tl, q: (s: string) => Element[]) {
  tl.fromTo(q('.dy-phone'), { opacity: 0 }, { opacity: 1, duration: 0.2, ease: 'power1.out' }, 0.12);
  tl.fromTo(
    q('.dy-phone'),
    { y: 190, rotationX: 16, transformPerspective: 1200, transformOrigin: '50% 100%' },
    { y: 0, rotationX: 0, duration: 0.52, ease: 'back.out(1.05)' },
    0.1,
  );
  tl.fromTo(q('.dy-lock-date, .dy-lock-clock'), { opacity: 0 }, { opacity: 1, duration: 0.2, stagger: 0.04 }, 0.4);
  tl.fromTo(q('.dy-notif'), { opacity: 0 }, { opacity: 1, duration: 0.1, ease: 'none' }, 0.4);
  tl.fromTo(q('.dy-notif'), { y: -86 }, { y: 0, duration: 0.36, ease: 'elastic.out(1, 0.55)' }, 0.4);
  tl.to(q('.dy-phone'), { keyframes: { rotation: [0, -1.4, 1.1, -0.7, 0] }, duration: 0.18, ease: 'none' }, 0.46);
  tl.fromTo(q('.dy-pwa'), { opacity: 0, x: -18 }, { opacity: 1, x: 0, duration: 0.32 }, 0.5);
}

/* ---------- 23:00 · the crew falls asleep, one by one ---------- */

function sleepIn(tl: Tl, q: (s: string) => Element[]) {
  tl.fromTo(q('.dy-lamp'), { opacity: 1 }, { opacity: 0, duration: 0.4, ease: 'power1.inOut' }, 0.32);
  tl.fromTo(q('.dy-stars'), { opacity: 0 }, { opacity: 1, duration: 0.3 }, 0.12);
  tl.fromTo(q('.dy-floor'), { scaleX: 0, opacity: 0 }, { scaleX: 1, opacity: 1, duration: 0.32, transformOrigin: '50% 50%' }, 0.12);

  const sleepers = q('.dy-sleeper');
  tl.fromTo(sleepers, { y: 38, opacity: 0 }, { y: 0, opacity: 1, duration: 0.28, stagger: 0.045, ease: 'back.out(1.5)' }, 0.1);

  sleepers.forEach((sleeper, index) => {
    const at = 0.36 + index * 0.065;
    const awake = sleeper.querySelector('.dy-awake');
    const asleep = sleeper.querySelector('.dy-asleep');
    tl.fromTo(awake, { opacity: 1 }, { opacity: 0, duration: 0.09, ease: 'none' }, at);
    tl.fromTo(asleep, { opacity: 0 }, { opacity: 1, duration: 0.09, ease: 'none' }, at);
    // the nod: a small drop with a squash, then settle
    tl.to(
      sleeper.querySelector('.dy-sleeper-body'),
      { keyframes: { yPercent: [0, 4, 0], scaleY: [1, 0.97, 1] }, duration: 0.16, ease: 'sine.inOut', transformOrigin: '50% 100%' },
      at,
    );
  });

  tl.fromTo(q('.dy-zzz-slot'), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.22, stagger: 0.09 }, 0.58);
  tl.fromTo(q('.dy-next-text'), { opacity: 0 }, { opacity: 1, duration: 0.22 }, 0.6);
  tl.fromTo(q('.dy-vault'), { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.22, ease: 'back.out(1.8)' }, 0.62);
  tl.fromTo(q('.dy-lock-open'), { opacity: 1 }, { opacity: 0, duration: 0.05, ease: 'none' }, 0.7);
  tl.fromTo(q('.dy-lock-shut'), { opacity: 0 }, { opacity: 1, duration: 0.05, ease: 'none' }, 0.7);
  tl.to(q('.dy-vault'), { keyframes: { scale: [1, 1.08, 1] }, duration: 0.1, ease: 'power2.out' }, 0.7);
}
