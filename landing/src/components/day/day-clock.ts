import { gsap } from 'gsap';

/**
 * The day's clock: an odometer of rolling digits, the progress line with its glowing orb,
 * the little sun-to-moon arc and the ambient tint of the ground. Everything is a pure function
 * of `u`, the position along the day in stop units (0 = first stop, 4 = last), so the scrubbed
 * timeline, the sticky clock on phones and the reduced-motion stack all paint the same way.
 */

const MIN_FILL = 0.0475; // the design's first dot already has a 60 px stub of progress
const WARM = 0.06; // warm 6 % in the morning
const COOL = 0.08; // cool grey 8 % at night, never purple

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const smooth = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};

const toMinutes = (time: string) => {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
};
const fromMinutes = (minutes: number) => {
  const rounded = Math.round(minutes);
  return `${String(Math.floor(rounded / 60)).padStart(2, '0')}:${String(rounded % 60).padStart(2, '0')}`;
};

// Sky: the sun crosses 07:00 to 18:30, the moon 18:00 to 01:00, both on the same arc and clipped by the horizon.
const SUN = [420, 1110] as const;
const MOON = [1080, 1500] as const;
const arcPoint = (f: number) => ({
  x: 60 - 52 * Math.cos(Math.PI * f),
  y: 32 - 26 * Math.sin(Math.PI * f),
});

interface Wheel {
  el: HTMLElement;
  set: (pos: number) => void;
}

function makeWheel(cells: number, modulo: number): Wheel {
  const el = document.createElement('span');
  el.className = 'dy-od-wheel';
  const col = document.createElement('span');
  col.className = 'dy-od-col';
  for (let i = 0; i < cells; i++) {
    const cell = document.createElement('i');
    cell.textContent = String(i % modulo);
    col.append(cell);
  }
  el.append(col);
  const setter = gsap.quickSetter(col, 'yPercent') as (value: number) => void;
  let last = NaN;
  return {
    el,
    set(pos) {
      if (pos === last) return;
      last = pos;
      setter((-pos / cells) * 100);
    },
  };
}

export interface Clock {
  /** Paint the whole clock for a position along the day (stop units, continuous). */
  render(u: number): void;
  /** Re-measure the progress bar (call after layout changes). */
  measure(): void;
  /** The two event labels (long and short), for the timeline to roll. */
  eventEls: HTMLElement[];
  destroy(): void;
}

export function createClock(
  section: HTMLElement,
  options: { tint: boolean },
): Clock | null {
  const clock = section.querySelector<HTMLElement>('[data-day-clock]');
  const now = clock?.querySelector<HTMLElement>('[data-clock-now]');
  if (!clock || !now) return null;

  const times = (section.dataset.times ?? '').split(',').map(toMinutes);
  const last = Math.max(1, times.length - 1);
  const eventTexts = JSON.parse(section.dataset.events ?? 'null') as string[] | null;
  const event = clock.querySelector<HTMLElement>('[data-clock-event]');
  const eventShort = clock.querySelector<HTMLElement>('[data-clock-short]');
  const stops = Array.from(clock.querySelectorAll<HTMLElement>('[data-stop]'));
  const stopNames = stops.map((stop) =>
    (stop.querySelector('.dy-stop-label')?.textContent ?? '').trim().replace(/^\d\d:\d\d[\s\u00a0]+/, ''),
  );
  const bar = clock.querySelector<HTMLElement>('[data-bar]');
  const progress = clock.querySelector<HTMLElement>('.dy-bar-progress');
  const orb = clock.querySelector<HTMLElement>('.dy-bar-orb');
  const sun = clock.querySelector<SVGGElement>('[data-sun]');
  const moon = clock.querySelector<SVGGElement>('[data-moon]');
  const stage = section.querySelector<HTMLElement>('[data-day-stage]');
  const lightSun = section.querySelector<HTMLElement>('.dy-light-sun');
  const lightMoon = section.querySelector<HTMLElement>('.dy-light-moon');
  const warm = section.querySelector<HTMLElement>('.dy-ground-warm');
  const cool = section.querySelector<HTMLElement>('.dy-ground-cool');

  const initialNow = now.textContent ?? '';

  // ---- the odometer: hh:mm as four wheels, readable text kept for screen readers ----
  const od = document.createElement('span');
  od.className = 'dy-od';
  od.setAttribute('aria-hidden', 'true');
  const wHT = makeWheel(3, 10);
  const wHU = makeWheel(11, 10);
  const colon = document.createElement('span');
  colon.className = 'dy-od-colon';
  colon.textContent = ':';
  const wMT = makeWheel(7, 6);
  const wMU = makeWheel(11, 10);
  od.append(wHT.el, wHU.el, colon, wMT.el, wMU.el);
  const sr = document.createElement('span');
  sr.className = 'dy-sr';
  sr.textContent = initialNow;
  now.textContent = '';
  now.append(od, sr);

  // ---- setters ----
  const setProgress = progress ? (gsap.quickSetter(progress, 'scaleX') as (v: number) => void) : null;
  const setOrbX = orb ? (gsap.quickSetter(orb, 'x', 'px') as (v: number) => void) : null;
  const setSun = sun ? { x: gsap.quickSetter(sun, 'x') as (v: number) => void, y: gsap.quickSetter(sun, 'y') as (v: number) => void } : null;
  const setMoon = moon ? { x: gsap.quickSetter(moon, 'x') as (v: number) => void, y: gsap.quickSetter(moon, 'y') as (v: number) => void } : null;
  const setWarm = warm ? (gsap.quickSetter(warm, 'opacity') as (v: number) => void) : null;
  const setCool = cool ? (gsap.quickSetter(cool, 'opacity') as (v: number) => void) : null;

  // the light of the day: a soft glow that crosses behind the stage with the sun, then the moon
  const glow = (el: HTMLElement | null) =>
    el
      ? { x: gsap.quickSetter(el, 'x', 'px') as (v: number) => void, y: gsap.quickSetter(el, 'y', 'px') as (v: number) => void, a: gsap.quickSetter(el, 'autoAlpha') as (v: number) => void }
      : null;
  const setSunLight = options.tint ? glow(lightSun) : null;
  const setMoonLight = options.tint ? glow(lightMoon) : null;

  let barWidth = 0;
  let stageW = 0;
  let stageH = 0;
  let shownIndex = -1;
  let reached = -1;
  const pings = new Map<HTMLElement, number>();

  const measure = () => {
    barWidth = bar?.clientWidth ?? 0;
    stageW = stage?.clientWidth ?? 0;
    stageH = stage?.clientHeight ?? 0;
  };
  measure();

  const minutesAt = (u: number) => {
    const c = clamp(u, 0, last);
    const seg = Math.min(last - 1, Math.floor(c));
    const f = c - seg;
    const a = times[seg] ?? 0;
    const b = times[seg + 1] ?? a;
    return a + (b - a) * f;
  };

  const render = (u: number) => {
    let c = clamp(u, 0, last);
    // a hair off a stop (rounding in the scrub) still reads as the stop's exact time
    const nearest = Math.round(c);
    if (Math.abs(c - nearest) < 0.0015) c = nearest;
    const m = minutesAt(c);

    // Odometer: each digit rolls as the one below it wraps, like a mechanical counter.
    const hh = Math.floor(m / 60);
    const mm = m - hh * 60;
    const units = mm % 10;
    const tens = Math.floor(mm / 10);
    const rollTens = smooth((units - 7.5) / 2.5);
    const rollHour = smooth((mm - 57.5) / 2.5);
    const hourUnits = hh % 10;
    wMU.set(units);
    wMT.set((tens + rollTens) % 6);
    wHU.set(hourUnits + rollHour);
    wHT.set(Math.floor(hh / 10) + (hourUnits === 9 ? rollHour : 0));

    // Progress line and its orb.
    const p = c / last;
    setProgress?.(Math.max(MIN_FILL, p));
    setOrbX?.(p * barWidth);

    // Sun to moon.
    if (setSun) {
      const s = arcPoint(clamp((m - SUN[0]) / (SUN[1] - SUN[0]), -0.25, 1.3));
      setSun.x(s.x);
      setSun.y(s.y);
    }
    if (setMoon) {
      const o = arcPoint(clamp((m - MOON[0]) / (MOON[1] - MOON[0]), -0.25, 1.3));
      setMoon.x(o.x);
      setMoon.y(o.y);
    }

    // Ambient ground: warm in the morning, neutral at noon, cool grey at night.
    if (options.tint) {
      setWarm?.(WARM * (1 - smooth((m - 480) / 240)));
      setCool?.(COOL * smooth((m - 900) / 480));
    } else {
      setWarm?.(0);
      setCool?.(0);
    }

    // The light: the sun climbs and falls across the stage (warm and low at the edges of the day, pale at noon), the moon follows.
    if (setSunLight) {
      const f = clamp((m - SUN[0]) / (SUN[1] - SUN[0]));
      const up = Math.sin(Math.PI * f);
      const edge = Math.min(1, f * 7, (1 - f) * 7);
      setSunLight.x(stageW * (0.05 + 0.9 * f));
      setSunLight.y(stageH * (0.62 - 0.45 * up));
      setSunLight.a(edge * (0.4 + 0.6 * (1 - up * up)));
    }
    if (setMoonLight) {
      const f = clamp((m - MOON[0]) / (MOON[1] - MOON[0]));
      const up = Math.sin(Math.PI * f);
      setMoonLight.x(stageW * (0.05 + 0.9 * f));
      setMoonLight.y(stageH * (0.62 - 0.45 * up));
      setMoonLight.a(Math.min(1, f * 5, (1 - f) * 5) * 0.9);
    }

    // Stops: reached dots stay green, the nearest one rings, and a dot the orb has just reached sends a ring out.
    const near = Math.round(c);
    const reachedNow = Math.floor(c + 0.001);
    if (reachedNow !== reached) {
      if (reached >= 0 && reachedNow > reached) {
        for (let index = reached + 1; index <= reachedNow; index++) {
          const stop = stops[index];
          if (!stop) continue;
          window.clearTimeout(pings.get(stop));
          stop.classList.remove('is-ping');
          void stop.offsetWidth; // restart the one-shot ring
          stop.classList.add('is-ping');
          pings.set(stop, window.setTimeout(() => stop.classList.remove('is-ping'), 800));
        }
      }
      reached = reachedNow;
      stops.forEach((stop, index) => stop.classList.toggle('is-reached', index <= reachedNow));
    }
    if (near !== shownIndex) {
      shownIndex = near;
      stops.forEach((stop, index) => stop.classList.toggle('is-active', index === near));
      const long = eventTexts?.[near];
      if (event && long) event.textContent = long;
      if (eventShort) eventShort.textContent = stopNames[near] ?? '';
      sr.textContent = fromMinutes(times[near] ?? 0);
    }
  };

  render(0);

  return {
    render,
    measure,
    eventEls: [event, eventShort].filter((el): el is HTMLElement => Boolean(el)),
    destroy() {
      now.textContent = initialNow;
      pings.forEach((id, stop) => {
        window.clearTimeout(id);
        stop.classList.remove('is-ping');
      });
      gsap.set([progress, orb, sun, moon, warm, cool, lightSun, lightMoon, ...[wHT, wHU, wMT, wMU].map((w) => w.el.firstElementChild)].filter(Boolean) as Element[], {
        clearProps: 'all',
      });
      stops.forEach((stop, index) => {
        stop.classList.toggle('is-reached', index === 0);
        stop.classList.toggle('is-active', index === 0);
      });
      const long = eventTexts?.[0];
      if (event && long) event.textContent = long;
      if (eventShort) eventShort.textContent = stopNames[0] ?? '';
    },
  };
}
