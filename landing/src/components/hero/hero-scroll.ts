import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { impulse } from './hero-life';

gsap.registerPlugin(ScrollTrigger);

/**
 * The hero's scroll story. One timeline, scrubbed by the page, in the units of its own length (0 to 1):
 *
 *   0.00  the crew crouches, the headline starts to leave through its masks, the install box starts to dock
 *   0.10  the crew takes the stage: Porcelana hops first, then Lia and Dev, then Atlas and Nina, along an arc
 *         that gets bigger the closer they are to the camera. The floor lights up and tilts toward the viewer.
 *   0.40  the stage is set: the camera pushes in, the spotlight sweeps across and calls the roll, one hop each
 *   0.76  curtain: the crew sinks behind the floor edge, outer ones first, the host last; the warm dawn of the
 *         next section rises behind them
 *
 * The page does not move while this plays: the hero is a CSS sticky block (see hero.css), so there is no pin
 * to measure and no spacer to push the sections below. The timeline only moves transforms and opacities.
 */

type Id = 'atlas' | 'lia' | 'porcelana' | 'dev' | 'nina';

interface Pose {
  /** Size on stage, 1 = the size in the design. The farther from the camera, the smaller. */
  s: number;
  /** Sideways travel, as a share of the stage's width. */
  dx: number;
  /** Depth: how far up the floor the bot stands, as a share of its own height. Negative is farther away. */
  dy: number;
  tilt: number;
  /** Height of the arc into place, as a share of the bot's height. */
  hop: number;
  /** Extra sideways travel on a window wider than 1440, as a share of the stage's width. */
  spread: number;
  /** When the arc into place starts. */
  at: number;
  /** When the spotlight calls this bot (apex of its small hop). */
  call: number;
  /** When it starts to sink behind the floor edge. */
  sink: number;
}

const POSES: Record<Id, Pose> = {
  porcelana: { s: 1.74, dx: 0, dy: 0.07, tilt: 0, hop: 0.34, spread: 0, at: 0.14, call: 0.59, sink: 0.84 },
  lia: { s: 1.46, dx: -0.045, dy: 0.0, tilt: -9, hop: 0.38, spread: 0.03, at: 0.19, call: 0.515, sink: 0.78 },
  dev: { s: 1.46, dx: 0.045, dy: 0.0, tilt: 9, hop: 0.38, spread: 0.03, at: 0.19, call: 0.665, sink: 0.81 },
  atlas: { s: 1.26, dx: -0.02, dy: -0.06, tilt: -11, hop: 0.42, spread: 0.08, at: 0.24, call: 0.466, sink: 0.72 },
  nina: { s: 1.26, dx: 0.02, dy: -0.06, tilt: 11, hop: 0.42, spread: 0.08, at: 0.24, call: 0.717, sink: 0.75 },
};

const ORDER: Id[] = ['atlas', 'lia', 'porcelana', 'dev', 'nina'];
const UP = 0.075;
const DOWN = 0.095;
const NAV_FALLBACK = 76;
/** Room under the phone stage, in px, for the floor's glow and the landing shadows while the hero is pinned. */
const STAGE_ROOM = 16;

/** Distance from the top of `root` to the top of `el`, excluding transforms. */
function offsetWithin(el: HTMLElement, root: HTMLElement): number {
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== root) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return y;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

interface Parts {
  hero: HTMLElement;
  track: HTMLElement;
  stage: HTMLElement;
  live: HTMLElement | null;
  sub: HTMLElement | null;
  words: HTMLElement[];
  cmd: HTMLElement | null;
  cmdLift: HTMLElement | null;
  note: HTMLElement | null;
  hint: HTMLElement | null;
  pad: HTMLElement | null;
  rows: HTMLElement[];
  floorHot: HTMLElement | null;
  sweep: HTMLElement | null;
  glowGreen: HTMLElement | null;
  glowWarm: HTMLElement | null;
  veil: HTMLElement | null;
  dusk: HTMLElement | null;
  orbs: HTMLElement[];
  motes: HTMLElement[];
}

function collect(hero: HTMLElement): Parts | null {
  const q = <T extends HTMLElement>(selector: string) => hero.querySelector<T>(selector);
  const all = <T extends HTMLElement>(selector: string) => Array.from(hero.querySelectorAll<T>(selector));
  const track = hero.closest<HTMLElement>('[data-hero-track]');
  const stage = q('[data-stage]');
  if (!track || !stage) return null;
  return {
    hero,
    track,
    stage,
    live: q('[data-hero-live]'),
    sub: q('[data-hero-sub]'),
    // The inner spans rise through their static mask wrappers: the same masks play the load-in and the exit.
    words: all('.hero-word-in'),
    cmd: q('[data-hero-cmd]'),
    cmdLift: q('[data-hero-cmd-lift]'),
    note: q('[data-hero-note]'),
    hint: q('[data-hint]'),
    pad: q('[data-pad]'),
    rows: all('[data-pad-row]'),
    floorHot: q('[data-floor-hot]'),
    sweep: q('[data-sweep]'),
    glowGreen: q('[data-glow="green"]'),
    glowWarm: q('[data-glow="warm"]'),
    veil: q('[data-veil]'),
    dusk: q('[data-dusk]'),
    orbs: all('[data-orb]'),
    motes: all('[data-mote]'),
  };
}

/**
 * One member of the crew on the timeline. The timeline tweens `st`; `apply` turns it into three transforms:
 * the bot (hop, growth, tilt, sink), its status pill (rides along, keeps its size) and its patch of floor
 * (stays on the ground, grows with the bot, its shadow shrinks while the bot is in the air).
 */
class Rider {
  readonly st = { s: 1, x: 0, y: 0, r: 0, hop: 0, call: 0, crouch: 0, sink: 0, shadow: 0, pk: 1, bump: 0 };
  readonly pose: Pose;
  readonly rig: HTMLElement;
  readonly host: HTMLElement;
  readonly pillRig: HTMLElement | null;
  readonly pill: HTMLElement | null;
  readonly foot: HTMLElement | null;
  readonly ringHit: HTMLElement | null;
  readonly shadow: HTMLElement | null;
  readonly glow: HTMLElement | null;
  /** Where the feet are, and where the pill's bottom centre is, in the stage's own pixels. */
  fx = 0;
  fy = 0;
  ax = 0;
  ay = 0;
  w = 190;
  private clean = true;

  constructor(
    readonly id: Id,
    hero: HTMLElement,
  ) {
    this.pose = POSES[id];
    this.rig = hero.querySelector<HTMLElement>(`[data-rig="${id}"]`) as HTMLElement;
    this.host = this.rig.offsetParent instanceof HTMLElement ? this.rig.offsetParent : this.rig;
    this.pillRig = hero.querySelector<HTMLElement>(`[data-pill="${id}"]`);
    this.pill = this.pillRig?.querySelector<HTMLElement>('.hero-pill') ?? null;
    this.foot = hero.querySelector<HTMLElement>(`[data-ring="${id}"]`);
    this.ringHit = this.foot?.querySelector<HTMLElement>('.hero-ring-hit') ?? null;
    this.shadow = this.foot?.querySelector<HTMLElement>('.hero-ring-shadow') ?? null;
    this.glow = this.foot?.querySelector<HTMLElement>('.hero-ring-glow') ?? null;
    this.measure();
  }

  measure() {
    const { host } = this;
    this.w = host.offsetWidth || 190;
    const originY = Number.parseFloat(getComputedStyle(this.rig).transformOrigin.split(' ')[1] ?? '') || this.w * 0.88;
    this.fx = host.offsetLeft + this.w / 2;
    this.fy = host.offsetTop + originY;
    if (this.pillRig && this.pillRig.offsetWidth) {
      this.ax = this.pillRig.offsetLeft + this.pillRig.offsetWidth / 2;
      this.ay = this.pillRig.offsetTop + this.pillRig.offsetHeight;
    } else {
      this.ax = this.fx;
      this.ay = this.fy - this.w * 0.8;
    }
  }

  apply() {
    const { st, w, pose } = this;
    const rest =
      st.s === 1 && st.pk === 1 && !st.x && !st.y && !st.r && !st.hop && !st.call && !st.crouch && !st.sink && !st.shadow && !st.bump;
    if (rest) {
      if (!this.clean) this.reset();
      return;
    }
    this.clean = false;

    const air = st.hop + st.call * 0.5;
    const lift = (st.hop * pose.hop + st.call * 0.2) * w * st.s;
    const drop = st.sink * w * st.s * 1.12;
    const y = st.y - lift + drop;
    const sx = st.s * (1 - 0.045 * air + 0.03 * st.crouch) * (1 - 0.08 * st.sink);
    const sy = st.s * (1 + 0.075 * air - 0.07 * st.crouch) * (1 - 0.08 * st.sink);
    this.rig.style.transform = `translate3d(${st.x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${(st.r + st.sink * pose.tilt * 0.3).toFixed(2)}deg) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    // the bubble keeps its size while the bot grows
    this.rig.style.setProperty('--inv', (1 / st.s).toFixed(3));

    if (this.pillRig) {
      const k = st.s - 1;
      this.pillRig.style.transform = `translate3d(${(st.x + (this.ax - this.fx) * k).toFixed(2)}px, ${(st.y - lift + (this.ay - this.fy) * k).toFixed(2)}px, 0)`;
    }
    if (this.pill) this.pill.style.scale = (st.pk * (1 + 0.08 * st.bump)).toFixed(3);
    if (this.foot) {
      this.foot.style.transform = `translate3d(${st.x.toFixed(2)}px, ${st.y.toFixed(2)}px, 0) scale(${st.s.toFixed(4)})`;
    }
    if (this.glow) this.glow.style.opacity = clamp(st.bump * 0.85 + st.call * 0.3, 0, 1).toFixed(3);
    if (this.shadow) {
      this.shadow.style.opacity = (st.shadow * (1 - 0.6 * clamp(air, 0, 1)) * (1 - st.sink)).toFixed(3);
      this.shadow.style.transform = `scale(${(1 - 0.28 * clamp(air, 0, 1)).toFixed(3)})`;
    }
  }

  reset() {
    this.clean = true;
    this.rig.style.transform = '';
    this.rig.style.removeProperty('--inv');
    if (this.pillRig) this.pillRig.style.transform = '';
    if (this.pill) this.pill.style.scale = '';
    if (this.foot) this.foot.style.transform = '';
    if (this.glow) this.glow.style.opacity = '';
    if (this.shadow) {
      this.shadow.style.opacity = '';
      this.shadow.style.transform = '';
    }
  }
}

/** Share the landing beat with the squash loop (hero-life) and the floor ripple. */
function landing(tl: gsap.core.Timeline, rider: Rider, at: number, reach: number, strength = 1) {
  const land = { v: 0 };
  impulse.land[rider.id] = land;
  tl.to(land, { v: strength, duration: 0.02, ease: 'power2.out' }, at);
  tl.to(land, { v: 0, duration: 0.14, ease: 'power2.out' }, at + 0.02);
  if (rider.ringHit) {
    tl.fromTo(
      rider.ringHit,
      { opacity: 0, scale: 0.3 },
      { opacity: 0.9, scale: reach, duration: 0.05, ease: 'power1.out', immediateRender: false },
      at,
    );
    tl.to(rider.ringHit, { opacity: 0, scale: reach * 1.6, duration: 0.17, ease: 'power2.out' }, at + 0.05);
  }
}

function riders(hero: HTMLElement): Rider[] {
  return ORDER.filter((id) => hero.querySelector(`[data-rig="${id}"]`)).map((id) => new Rider(id, hero));
}

/** Desktop: one sticky frame, one timeline for the whole story. */
function buildStory(parts: Parts): () => void {
  const { hero, track, stage } = parts;
  const crew = riders(hero);
  const vh = () => window.innerHeight;
  const stageW = () => stage.offsetWidth;
  /** The hero sticks higher than the window when the window is shorter than the 900 px frame. */
  const stuckTop = () => Math.min(0, window.innerHeight - 900);
  const lift = () => Math.round(vh() * 0.2);

  const header = () => document.querySelector<HTMLElement>('[data-header]');
  const dockTop = () => (header()?.getBoundingClientRect().height ?? NAV_FALLBACK) + 18;
  /** Where the install box ends up, relative to where it is: a compact bar under the nav. */
  const dockY = () => {
    if (!parts.cmd) return 0;
    const h = parts.cmd.offsetHeight;
    const centre = offsetWithin(parts.cmd, hero) + h / 2;
    return dockTop() - stuckTop() + (h * 0.84) / 2 - centre;
  };
  /**
   * How much of the formation's growth the window can take. The host, at the top of her roll-call hop, must stay
   * under the docked box; a short window gets a smaller formation, a tall one a bigger one.
   */
  const fit = () => {
    const porcelana = crew.find((r) => r.id === 'porcelana');
    if (!porcelana) return 1;
    const floor = offsetWithin(stage, hero) + stage.offsetHeight * 0.8264 - lift();
    const bar = dockTop() - stuckTop() + (parts.cmd ? parts.cmd.offsetHeight * 0.84 : 54) + 36;
    const room = (floor - bar) / (porcelana.w * 1.1 * 0.99);
    return clamp((room - 1) / (POSES.porcelana.s - 1), 0.25, 1.3);
  };
  /** A wide window gives the outer bots more room to stand apart. */
  const wide = () => clamp((window.innerWidth - 1440) / 480, 0, 1);
  const travel = (pose: Pose) => stageW() * (pose.dx + Math.sign(pose.dx) * pose.spread * wide());

  const measure = () => crew.forEach((rider) => rider.measure());
  const apply = () => {
    for (const rider of crew) rider.apply();
    impulse.wake();
  };

  const tl = gsap.timeline({
    defaults: { ease: 'none' },
    onUpdate: apply,
    scrollTrigger: {
      id: 'hero-story',
      trigger: track,
      start: () => `top ${stuckTop()}px`,
      end: () => `+=${track.offsetHeight - hero.offsetHeight}`,
      scrub: 0.6,
      invalidateOnRefresh: true,
      onRefreshInit: measure,
    },
  });
  tl.addLabel('rest', 0);

  // ---- the words ----
  if (parts.live) tl.to(parts.live, { opacity: 0, y: -12, duration: 0.07, ease: 'power1.in' }, 0);
  if (parts.note) tl.to(parts.note, { opacity: 0, duration: 0.07 }, 0.01);
  if (parts.hint) tl.to(parts.hint, { opacity: 0, duration: 0.07 }, 0.01);
  if (parts.words.length) {
    tl.to(
      parts.words,
      {
        yPercent: -135,
        rotation: -4,
        x: (index) => (index - (parts.words.length - 1) / 2) * 5,
        duration: 0.09,
        stagger: 0.01,
        ease: 'power2.in',
      },
      0.01,
    );
  }
  if (parts.sub) tl.to(parts.sub, { opacity: 0, y: -22, duration: 0.12, ease: 'power1.in' }, 0.05);

  // ---- the install box docks into a bar under the nav ----
  if (parts.cmd) tl.to(parts.cmd, { y: dockY, scale: 0.84, duration: 0.2, ease: 'power3.out' }, 0.075);
  if (parts.cmdLift) tl.to(parts.cmdLift, { opacity: 1, duration: 0.08 }, 0.2);

  // ---- the camera: the stage rises into the room the headline left, then pushes in ----
  tl.addLabel('crew-arrives', 0.13);
  tl.to(stage, { y: () => -lift(), scale: 1.04, duration: 0.3, ease: 'power2.inOut' }, 0.1);
  tl.to(stage, { scale: 1.1, duration: 0.34 }, 0.4);
  tl.to(impulse.depth, { v: 2.1, duration: 0.3, ease: 'power2.out' }, 0.14);
  tl.to(impulse.depth, { v: 1, duration: 0.14, ease: 'power1.in' }, 0.8);

  // ---- the floor: it lights up, tilts toward the viewer, and slides toward the camera ----
  if (parts.pad) {
    tl.fromTo(
      parts.pad,
      { opacity: 0, scale: 0.8, rotationX: 62 },
      { opacity: 1, scale: 1.1, rotationX: 56, duration: 0.32, ease: 'power2.out', immediateRender: false },
      0.1,
    );
    tl.to(parts.pad, { scaleY: 1.12, rotationX: 46, duration: 0.4, ease: 'sine.inOut' }, 0.44);
    tl.to(parts.pad, { opacity: 0, duration: 0.16, ease: 'power1.in' }, 0.8);
  }
  parts.rows.forEach((row, index) => {
    const at = 0.1 + index * 0.075;
    const reach = () => (parts.pad?.offsetHeight ?? 300) * 0.96;
    tl.fromTo(row, { y: 0, scaleX: 0.9, scaleY: 0.7 }, { y: reach, scaleX: 1.4, scaleY: 1.6, duration: 0.34, ease: 'power2.in', immediateRender: false }, at);
    tl.fromTo(row, { opacity: 0 }, { opacity: 0.9, duration: 0.1, immediateRender: false }, at);
    tl.to(row, { opacity: 0, duration: 0.1 }, at + 0.24);
  });
  if (parts.floorHot) {
    tl.fromTo(
      parts.floorHot,
      { opacity: 0, scaleX: 0.5 },
      { opacity: 0.85, scaleX: 1.04, duration: 0.34, ease: 'power2.out', immediateRender: false },
      0.1,
    );
    tl.to(parts.floorHot, { opacity: 0.2, duration: 0.2 }, 0.78);
  }
  if (parts.sweep) {
    tl.fromTo(
      parts.sweep,
      { x: () => -stageW() * 0.17 },
      { x: () => stageW() * 0.87, duration: 0.3, ease: 'none', immediateRender: false },
      0.44,
    );
    tl.fromTo(parts.sweep, { opacity: 0 }, { opacity: 1, duration: 0.05, immediateRender: false }, 0.44);
    tl.to(parts.sweep, { opacity: 0, duration: 0.05 }, 0.69);
  }

  // ---- light behind the stage ----
  if (parts.glowGreen) {
    tl.to(parts.glowGreen, { opacity: 0.9, duration: 0.34, ease: 'power1.out' }, 0.08);
    tl.to(parts.glowGreen, { opacity: 0, duration: 0.2 }, 0.72);
  }
  if (parts.glowWarm) {
    // the next section rises behind the crew: a warm dawn that climbs from under the floor
    tl.fromTo(parts.glowWarm, { y: () => vh() * 0.22, opacity: 0 }, { y: 0, opacity: 1, duration: 0.28, ease: 'power2.out', immediateRender: false }, 0.72);
  }
  if (parts.dusk) tl.to(parts.dusk, { opacity: 0.92, duration: 0.2, ease: 'power1.inOut' }, 0.72);
  if (parts.veil) tl.to(parts.veil, { opacity: 0.9, duration: 0.2 }, 0.8);
  parts.orbs.forEach((orb, index) => {
    tl.to(orb, { opacity: 0.8, duration: 0.2, ease: 'power1.out' }, 0.1 + index * 0.04);
    tl.to(orb, { opacity: 0, duration: 0.14 }, 0.78 + index * 0.02);
    tl.to(orb, { y: () => -vh() * (0.2 + index * 0.1) * (index % 2 ? -1 : 1), duration: 1 }, 0);
  });
  parts.motes.forEach((mote, index) => {
    const rise = Number.parseFloat(mote.dataset.rise ?? '0.5');
    const peak = 0.4 + ((index * 37) % 10) * 0.05;
    tl.to(mote, { opacity: peak, duration: 0.14, ease: 'power1.out' }, 0.1 + (index % 6) * 0.02);
    tl.to(mote, { opacity: 0, duration: 0.12, ease: 'power1.in' }, 0.8 + (index % 5) * 0.015);
    tl.to(mote, { y: () => -vh() * rise * 1.15, duration: 1 }, 0);
  });

  // ---- the crew ----
  const scaleOf = (pose: Pose) => 1 + (pose.s - 1) * fit();
  for (const rider of crew) {
    const { pose, st, pillRig } = rider;

    // crouch, then the arc into place along the depth of the stage
    tl.to(st, { crouch: 1, duration: 0.05, ease: 'power2.out' }, pose.at - 0.045);
    tl.to(st, { crouch: 0, duration: 0.03, ease: 'power2.out' }, pose.at);
    tl.to(st, { shadow: 1, duration: 0.1 }, pose.at - 0.02);
    // on stage the pills are a little smaller than the stage's push-in would make them, so neighbours never touch
    tl.to(st, { pk: 0.84, duration: 0.3, ease: 'power3.out' }, pose.at);
    tl.to(
      st,
      { s: () => scaleOf(pose), x: () => travel(pose), y: () => pose.dy * rider.w, duration: 0.36, ease: 'power3.out' },
      pose.at,
    );
    tl.to(st, { hop: 1, r: pose.tilt, duration: UP, ease: 'power2.out' }, pose.at);
    tl.to(st, { hop: 0, r: 0, duration: DOWN, ease: 'power2.in' }, pose.at + UP);
    landing(tl, rider, pose.at + UP + DOWN, 1.12);

    // the spotlight calls the roll
    const calling = pose.call - 0.04;
    tl.to(st, { call: 1, duration: 0.04, ease: 'power2.out' }, calling);
    tl.to(st, { call: 0, duration: 0.05, ease: 'power2.in' }, calling + 0.04);
    landing(tl, rider, calling + 0.09, 1.04, 0.55);
    tl.to(st, { bump: 1, duration: 0.03, ease: 'power2.out' }, pose.call - 0.05);
    tl.to(st, { bump: 0, duration: 0.07, ease: 'power2.in' }, pose.call - 0.02);

    // curtain: down through the floor edge, the pill leaves first
    if (pillRig) tl.to(pillRig, { opacity: 0, duration: 0.05, ease: 'power1.in' }, pose.sink - 0.03);
    tl.to(st, { sink: 1, duration: 0.12, ease: 'power2.in' }, pose.sink);
    tl.to(rider.rig, { opacity: 0, duration: 0.05, ease: 'power1.in' }, pose.sink + 0.075);
  }

  // ---- looks ----
  tl.to(impulse.gaze, { v: 1, duration: 0.06, ease: 'power1.inOut' }, 0.34);
  tl.to(impulse.gaze, { v: 0, duration: 0.05, ease: 'power1.inOut' }, 0.45);
  tl.addLabel('roll-call', 0.44);
  tl.addLabel('curtain', 0.72);
  tl.to(impulse.look, { v: 1, duration: 0.1, ease: 'power1.inOut' }, 0.7);
  tl.to(impulse.look, { v: 0, duration: 0.07, ease: 'power1.inOut' }, 0.92);
  tl.to({}, { duration: 1 }, 0);
  tl.addLabel('release', 1);

  // Every tween must end inside 0 to 1, or the page would play the story faster than the markers say.
  if (import.meta.env.DEV && tl.duration() > 1.0001) {
    const late = tl.getChildren(false).filter((child) => child.endTime() > 1.0001);
    console.warn('hero story is longer than 1:', tl.duration(), late.map((child) => `${String((child.targets?.()[0] as HTMLElement | undefined)?.className ?? 'obj')} @${child.startTime().toFixed(3)}+${child.duration().toFixed(3)}`));
  }

  measure();

  return () => {
    tl.scrollTrigger?.kill();
    tl.kill();
    crew.forEach((rider) => rider.reset());
    impulse.look.v = 0;
    impulse.gaze.v = 0;
    impulse.depth.v = 1;
    impulse.land = {};
  };
}

/**
 * Phone and short windows: the crew answers with one wave of hops and the floor lights. The hero is sticky here too
 * (see hero.css): it sticks with the stage's bottom edge on the smallest viewport, and the story plays over the
 * track's extra scroll, so the page never carries the stage away before the story ends.
 */
function buildLight(parts: Parts): () => void {
  const { hero, track, stage } = parts;
  const crew = riders(hero);
  /** Where the stage ends inside the hero, plus room for the hops' shadows: the sticky top keeps it on screen. */
  const pinStage = () => {
    const end = offsetWithin(stage, hero) + stage.offsetHeight + STAGE_ROOM;
    hero.style.setProperty('--hero-stage-end', `${Math.ceil(end)}px`);
  };
  const stuckTop = () => Number.parseFloat(getComputedStyle(hero).top) || 0;
  const measure = () => {
    pinStage();
    crew.forEach((rider) => rider.measure());
  };
  const apply = () => {
    for (const rider of crew) rider.apply();
    impulse.wake();
  };
  pinStage();

  const tl = gsap.timeline({
    defaults: { ease: 'none' },
    onUpdate: apply,
    scrollTrigger: {
      id: 'hero-story-light',
      trigger: track,
      start: () => `top ${stuckTop()}px`,
      end: () => `+=${track.offsetHeight - hero.offsetHeight}`,
      scrub: 0.5,
      invalidateOnRefresh: true,
      onRefreshInit: measure,
    },
  });

  if (parts.glowGreen) {
    tl.to(parts.glowGreen, { opacity: 0.7, duration: 0.4, ease: 'power1.out' }, 0.06);
    tl.to(parts.glowGreen, { opacity: 0.1, duration: 0.3 }, 0.7);
  }
  if (parts.pad) {
    tl.fromTo(
      parts.pad,
      { opacity: 0, scale: 0.9, rotationX: 36 },
      { opacity: 0.8, scale: 1.08, rotationX: 28, duration: 0.4, ease: 'power2.out', immediateRender: false },
      0.06,
    );
    tl.to(parts.pad, { opacity: 0, duration: 0.24 }, 0.74);
  }
  parts.rows.forEach((row, index) => {
    const at = 0.06 + index * 0.08;
    const reach = () => (parts.pad?.offsetHeight ?? 200) * 0.96;
    tl.fromTo(row, { y: 0, scaleX: 0.9, scaleY: 0.7 }, { y: reach, scaleX: 1.4, scaleY: 1.6, duration: 0.32, ease: 'power2.in', immediateRender: false }, at);
    tl.fromTo(row, { opacity: 0 }, { opacity: 0.8, duration: 0.1, immediateRender: false }, at);
    tl.to(row, { opacity: 0, duration: 0.1 }, at + 0.22);
  });
  parts.orbs.forEach((orb, index) => {
    tl.to(orb, { opacity: 0.8, duration: 0.2 }, 0.04 + index * 0.03);
    tl.to(orb, { y: () => -window.innerHeight * (0.1 + index * 0.06) * (index % 2 ? -1 : 1), duration: 1 }, 0);
    tl.to(orb, { opacity: 0, duration: 0.2 }, 0.8);
  });
  parts.motes.forEach((mote, index) => {
    const rise = Number.parseFloat(mote.dataset.rise ?? '0.5');
    tl.to(mote, { opacity: 0.4 + ((index * 37) % 10) * 0.05, duration: 0.12 }, 0.04 + (index % 6) * 0.02);
    tl.to(mote, { y: () => -window.innerHeight * rise * 0.7, duration: 1 }, 0);
    tl.to(mote, { opacity: 0, duration: 0.14 }, 0.82);
  });

  // a wave of hops from the middle out, with the page
  const order: Id[] = ['porcelana', 'lia', 'dev', 'atlas', 'nina'];
  for (const rider of crew) {
    const rank = order.indexOf(rider.id);
    const at = 0.08 + rank * 0.045;
    const { st, pose } = rider;
    tl.to(st, { crouch: 1, duration: 0.04, ease: 'power2.out' }, at - 0.04);
    tl.to(st, { crouch: 0, duration: 0.03 }, at);
    tl.to(st, { shadow: 1, duration: 0.08 }, at);
    tl.to(st, { s: 1 + (pose.s - 1) * 0.3, y: () => pose.dy * rider.w * 0.4, duration: 0.3, ease: 'power3.out' }, at);
    tl.to(st, { hop: 0.65, r: pose.tilt * 0.5, duration: 0.07, ease: 'power2.out' }, at);
    tl.to(st, { hop: 0, r: 0, duration: 0.09, ease: 'power2.in' }, at + 0.07);
    landing(tl, rider, at + 0.16, 1.1, 0.8);
    tl.to(st, { shadow: 0, duration: 0.2 }, 0.7);
    if (rider.pillRig) tl.to(rider.pillRig, { opacity: 0, duration: 0.1 }, 0.78);
  }
  tl.to(impulse.look, { v: 0.8, duration: 0.2, ease: 'power1.inOut' }, 0.5);
  tl.to({}, { duration: 1 }, 0);

  measure();

  return () => {
    tl.scrollTrigger?.kill();
    tl.kill();
    crew.forEach((rider) => rider.reset());
    impulse.look.v = 0;
    impulse.land = {};
    hero.style.removeProperty('--hero-stage-end');
  };
}

export function initHeroScroll(hero: HTMLElement): () => void {
  const parts = collect(hero);
  if (!parts) return () => {};

  const mm = gsap.matchMedia();
  let alive = true;
  let timer = 0;
  const setup = () => {
    if (!alive) return;
    mm.add(
      {
        story: '(min-width: 1024px) and (min-height: 700px) and (prefers-reduced-motion: no-preference)',
        light: '(max-width: 1023px), (max-height: 699px)',
        motion: '(prefers-reduced-motion: no-preference)',
      },
      (context) => {
        const { story, light, motion } = context.conditions as { story: boolean; light: boolean; motion: boolean };
        if (!motion) return undefined;
        if (story) return buildStory(parts);
        if (light) return buildLight(parts);
        return undefined;
      },
    );
  };

  // The load-in plays its own CSS animations first (about 1.5 s): the story starts after them and after the fonts.
  const fontsReady = document.fonts?.ready ?? Promise.resolve();
  void fontsReady.then(() => {
    timer = window.setTimeout(setup, Math.max(0, 1600 - performance.now()));
  });

  return () => {
    alive = false;
    window.clearTimeout(timer);
    mm.revert();
  };
}
