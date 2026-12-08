import type { BotHandle } from './bots';

/**
 * The hero's live layer: everything that reacts to the cursor or to how fast the page is scrolling.
 * One rAF loop that sleeps when nothing moves: eyes and lean follow the pointer, layers shift with the
 * pointer by depth, a soft light follows it, and the bots squash and stretch with the scroll speed.
 */

const REACH = 600; // px: eyes follow the cursor within this distance
const PUPIL = 6; // px at the design's 190 px bot
const LEAN = 4; // deg
const LERP = 0.15; // per frame
const PARALLAX_X = 22; // px at depth 1
const PARALLAX_Y = 9;
const SQUASH_AT = 3000; // px/s of scroll that gives the full stretch
const STRETCH = 0.085;
const HISTORY = 24;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Written by the scroll timeline (hero-scroll.ts), read by the loop below. */
export const impulse = {
  /** 0 to 1 while a bot lands from its hop: the loop turns it into a squash. */
  land: {} as Record<string, { v: number }>,
  /** 0 to 1: the crew looks down, toward the next section, while it walks off. */
  look: { v: 0 },
  /** 0 to 1: the crew looks at the host in the middle, while the roll call runs. */
  gaze: { v: 0 },
  /** How deep the camera is: the closer the crew, the more the cursor moves the layers. */
  depth: { v: 1 },
  /** The loop wakes the timeline's reader on demand. */
  wake: () => {},
};

export interface LifeOptions {
  hero: HTMLElement;
  stage: HTMLElement;
  handles: () => BotHandle[];
  reduced: { current: boolean };
}

interface Flex {
  el: HTMLElement;
  id: string;
  lag: number;
  sq: number;
  vel: number;
  shown: number;
}

interface Layer {
  el: HTMLElement;
  depth: number;
  x: number;
  y: number;
}

export function startHeroLife({ hero, stage, handles, reduced }: LifeOptions): () => void {
  const pointer = { x: 0, y: 0, active: false, touch: false, touchUntil: 0 };
  const par = { x: 0, y: 0 };
  const spot = { x: 0, y: 0, on: false };
  const spotEl = hero.querySelector<HTMLElement>('[data-spot]');

  const layers: Layer[] = Array.from(hero.querySelectorAll<HTMLElement>('[data-depth]')).map((el) => ({
    el,
    depth: Number.parseFloat(el.dataset.depth ?? '0'),
    x: 0,
    y: 0,
  }));
  const flexes: Flex[] = Array.from(stage.querySelectorAll<HTMLElement>('[data-flex]')).map((el) => ({
    el,
    id: el.dataset.flex ?? '',
    lag: Number(el.dataset.lag ?? 3),
    sq: 0,
    vel: 0,
    shown: 0,
  }));

  let visible = true;
  let raf = 0;
  let last = 0;
  let idleTimer = 0;
  let lastAct = performance.now();
  let scrollY = window.scrollY;
  let speed = 0; // smoothed scroll speed, px/s, signed (down is positive)
  const history = new Array<number>(HISTORY).fill(0);
  let head = 0;

  const all = () => handles();

  const tick = (time: number) => {
    raf = 0;
    if (!visible || document.hidden) {
      last = 0;
      return;
    }
    const dt = last ? Math.min(0.05, (time - last) / 1000) : 1 / 60;
    last = time;
    const now = performance.now();
    const calm = reduced.current;
    let moving = false;

    // how fast is the page moving
    const y = window.scrollY;
    const raw = (y - scrollY) / dt;
    scrollY = y;
    speed += (raw - speed) * 0.22;
    if (Math.abs(speed) < 3 && Math.abs(raw) < 1) speed = 0;
    head = (head + 1) % HISTORY;
    history[head] = speed;
    if (speed !== 0) moving = true;

    // squash and stretch: the wave starts at the middle of the crew and travels outwards
    for (const f of flexes) {
      const heard = history[(head - f.lag + HISTORY) % HISTORY] ?? 0;
      const stretch = calm ? 0 : Math.abs(clamp(heard / SQUASH_AT, -1, 1)) * STRETCH;
      const land = calm ? 0 : (impulse.land[f.id]?.v ?? 0) * 0.13;
      const target = stretch - land;
      f.vel += (260 * (target - f.sq) - 16 * f.vel) * dt;
      f.sq += f.vel * dt;
      if (Math.abs(f.sq - target) > 0.0005 || Math.abs(f.vel) > 0.01) moving = true;
      if (Math.abs(f.sq - f.shown) > 0.0002) {
        f.shown = f.sq;
        f.el.style.transform = Math.abs(f.sq) < 0.0008 ? '' : `scale(${(1 - f.sq * 0.6).toFixed(4)}, ${(1 + f.sq).toFixed(4)})`;
      }
    }

    // cursor: parallax by depth and the light under it
    const live = pointer.active && (!pointer.touch || now < pointer.touchUntil) && !calm;
    const hover = pointer.active && !pointer.touch && !calm;
    const tx = hover ? (pointer.x / window.innerWidth - 0.5) * 2 : 0;
    const ty = hover ? (pointer.y / window.innerHeight - 0.5) * 2 : 0;
    par.x += (tx - par.x) * 0.07;
    par.y += (ty - par.y) * 0.07;
    if (Math.abs(tx - par.x) > 0.0008 || Math.abs(ty - par.y) > 0.0008) moving = true;
    for (const layer of layers) {
      const nx = par.x * PARALLAX_X * layer.depth * impulse.depth.v;
      const ny = par.y * PARALLAX_Y * layer.depth * impulse.depth.v;
      if (Math.abs(nx - layer.x) > 0.01 || Math.abs(ny - layer.y) > 0.01) {
        layer.x = nx;
        layer.y = ny;
        layer.el.style.translate = `${nx.toFixed(2)}px ${ny.toFixed(2)}px`;
      }
    }
    if (spotEl) {
      const box = hero.getBoundingClientRect();
      const gx = pointer.x - box.left;
      const gy = pointer.y - box.top;
      if (hover) {
        if (!spot.on) {
          spot.x = gx;
          spot.y = gy;
          spot.on = true;
          spotEl.dataset.on = '';
        }
        spot.x += (gx - spot.x) * 0.16;
        spot.y += (gy - spot.y) * 0.16;
        if (Math.abs(gx - spot.x) > 0.3 || Math.abs(gy - spot.y) > 0.3) moving = true;
        spotEl.style.translate = `${(spot.x - 320).toFixed(1)}px ${(spot.y - 320).toFixed(1)}px`;
      } else if (spot.on) {
        spot.on = false;
        delete spotEl.dataset.on;
      }
    }

    // eyes and lean: the cursor first, otherwise the way the page is going
    const lookScroll = calm ? 0 : clamp(speed / 2600, -1, 1);
    const lookDown = calm ? 0 : impulse.look.v;
    const gaze = calm ? 0 : impulse.gaze.v;
    const centre = stage.getBoundingClientRect();
    const mid = centre.left + centre.width / 2;
    const frame = all().map((h) => ({ h, rect: h.rect?.getBoundingClientRect() }));
    for (const { h, rect } of frame) {
      if (!rect) continue;
      let ex = 0;
      let ey = 0;
      let el = 0;
      const unit = rect.width / 190;
      let followed = false;
      if (live) {
        const dx = pointer.x - (rect.left + rect.width / 2);
        const dy = pointer.y - (rect.top + rect.height / 2);
        const d = Math.hypot(dx, dy);
        if (d < REACH && d > 0.5) {
          const reach = Math.min(1, d / 140) * PUPIL * unit;
          ex = (dx / d) * reach;
          ey = (dy / d) * reach;
          el = clamp(dx / REACH, -1, 1) * LEAN;
          followed = true;
        }
      }
      if (!followed) {
        ey += clamp(lookScroll * 0.9 + lookDown, -1, 1) * PUPIL * unit;
        const away = mid - (rect.left + rect.width / 2);
        if (gaze > 0 && Math.abs(away) > 24) ex += Math.sign(away) * gaze * PUPIL * unit * 0.9;
      }
      const c = h.cur;
      c.ex += (ex - c.ex) * LERP;
      c.ey += (ey - c.ey) * LERP;
      c.lean += (el - c.lean) * LERP;
      if (Math.abs(ex - c.ex) > 0.02 || Math.abs(ey - c.ey) > 0.02 || Math.abs(el - c.lean) > 0.01) moving = true;
    }
    for (const { h } of frame) {
      const c = h.cur;
      h.eyes?.style.setProperty('--ex', `${c.ex.toFixed(2)}px`);
      h.eyes?.style.setProperty('--ey', `${c.ey.toFixed(2)}px`);
      if (h.button) h.button.style.rotate = `${c.lean.toFixed(2)}deg`;
    }

    if (moving || impulse.look.v !== 0 || impulse.gaze.v !== 0) raf = requestAnimationFrame(tick);
    else last = 0;
  };

  const kick = () => {
    if (!raf && visible && !document.hidden) raf = requestAnimationFrame(tick);
  };
  impulse.wake = kick;

  const touched = () => {
    lastAct = performance.now();
  };

  const onMove = (event: PointerEvent) => {
    touched();
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
    pointer.touch = event.pointerType === 'touch';
    if (pointer.touch) {
      pointer.touchUntil = performance.now() + 2000;
      window.setTimeout(kick, 2020);
    }
    kick();
  };
  const onLeave = () => {
    pointer.active = false;
    kick();
  };
  const onScroll = () => {
    touched();
    kick();
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', onMove, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('keydown', touched);
  document.documentElement.addEventListener('pointerleave', onLeave);

  const io = new IntersectionObserver(
    ([entry]) => {
      visible = !!entry?.isIntersecting;
      if (visible) kick();
    },
    { rootMargin: '80px' },
  );
  io.observe(stage);

  // idle 8 s: a random bot blinks or yawns
  const schedule = (ms: number) => {
    idleTimer = window.setTimeout(() => {
      const idleFor = performance.now() - lastAct;
      if (idleFor < 8000 || !visible || document.hidden || reduced.current) {
        schedule(Math.max(1000, 8000 - idleFor));
        return;
      }
      const rested = all().filter((h) => !h.busy());
      const pick = rested[Math.floor(Math.random() * rested.length)];
      if (pick) {
        if (Math.random() < 0.5) pick.blink();
        else pick.yawn();
      }
      schedule(8000);
    }, ms);
  };
  schedule(8000);

  return () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerdown', onMove);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('keydown', touched);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    io.disconnect();
    window.clearTimeout(idleTimer);
    if (raf) cancelAnimationFrame(raf);
    impulse.wake = () => {};
    for (const layer of layers) layer.el.style.translate = '';
    for (const f of flexes) f.el.style.transform = '';
  };
}
