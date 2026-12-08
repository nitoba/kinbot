import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { getSmoothScroll } from '../../lib/smooth-scroll';
import { createClock } from './day-clock';
import { ENTER, buildEnter, buildExit, prepareBeat, prepareTyping } from './day-scenes';
import { setupSnap } from './day-snap';

gsap.registerPlugin(ScrollTrigger);

/**
 * Section 02, "One day with your crew".
 *
 *  pin     (desktop)  the stage pins under the nav for about five screens. ONE master timeline,
 *                     scrubbed by scroll, owns the clock, the ground and the five stops; each
 *                     stop is a label and the scroll glides to the nearest one.
 *  flow    (tablet, phone, short windows)  no pin: the beats stack, the clock sticks under the nav and
 *                     follows the beat on screen; each beat's entrance is scrubbed on its own.
 *  static  (prefers-reduced-motion)  the beats stack, nothing moves; the clock just names the beat in view.
 */

const TAIL = 0.15; // a short hold after the last stop, so the final scene rests pinned
const SEGMENT_VH = 1.1; // screens of scroll from one stop to the next

// Between two stops (s = 0 .. 1): rest, one card leaves while the next arrives (they overlap, so the stage is never
// empty), rest. The clock only moves while the cards are changing, so at a stop it always reads that stop's exact time.
const HOLD = 0.14; // each stop rests this long on both sides
const EXIT_AT = HOLD;
const EXIT_LEN = 0.32;
const ENTER_AT = HOLD + 0.07;
const ENTER_LEN = 1 - HOLD - ENTER_AT; // 0.65, so the arrival ends exactly where the rest begins
const ANCHOR = 0.55; // the line of the viewport the stacked layout reads the "current" beat from

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

type Mode = 'pin' | 'flow' | 'static';

/** Wait until the approval demo has hydrated (it marks itself), so GSAP never touches nodes React is about to adopt. */
function whenHydrated(section: HTMLElement, timeout = 5000) {
  return new Promise<void>((resolve) => {
    const started = performance.now();
    const check = () => {
      const host = section.querySelector('.dy-appr');
      if (!host || host.hasAttribute('data-hydrated') || performance.now() - started > timeout) resolve();
      else window.setTimeout(check, 40);
    };
    check();
  });
}

export function initDay() {
  const section = document.querySelector<HTMLElement>('[data-day-section]');
  if (!section || section.dataset.dayReady) return;
  section.dataset.dayReady = 'true';

  const track = section.querySelector<HTMLElement>('[data-day-track]');
  const stage = section.querySelector<HTMLElement>('[data-day-stage]');
  const beatsEl = section.querySelector<HTMLElement>('.dy-beats');
  const beats = Array.from(section.querySelectorAll<HTMLElement>('[data-beat]'));
  if (!track || !stage || !beatsEl || !beats.length) return;

  const last = beats.length - 1;
  const roomSlot = section.querySelector<HTMLElement>('[data-sim-slot="room"]');
  const roomIndex = beats.findIndex((beat) => beat.classList.contains('dy-beat-room'));
  const hitButtons = Array.from(section.querySelectorAll<HTMLButtonElement>('[data-stop-hit]'));

  /** Which beat is "on": it carries the approval keys and the live loops, and wakes the room simulation. */
  function setLive(index: number, on: boolean) {
    const beat = beats[index];
    if (!beat) return;
    beat.classList.toggle('is-live', on);
    if (index === roomIndex && roomSlot) roomSlot.setAttribute('data-active', on ? 'true' : 'false');
  }

  let mm: gsap.MatchMedia | null = null;
  let builtWidth = 0;

  function build() {
    builtWidth = window.innerWidth;
    mm = gsap.matchMedia();

    mm.add(
      {
        // the callback only runs when a named query matches, so "motion" is what makes the stacked layout a case of its own
        pin: '(min-width: 1100px) and (min-height: 600px) and (prefers-reduced-motion: no-preference)',
        motion: '(prefers-reduced-motion: no-preference)',
        reduced: '(prefers-reduced-motion: reduce)',
      },
      (context) => {
        const { pin, reduced } = context.conditions as { pin: boolean; motion: boolean; reduced: boolean };
        const mode: Mode = reduced ? 'static' : pin ? 'pin' : 'flow';

        section!.dataset.mode = mode;
        section!.classList.toggle('is-pinned', mode === 'pin');
        section!.classList.toggle('is-sticky', mode === 'flow');

        const clock = createClock(section!, { tint: mode !== 'static' });
        const cleanups: Array<() => void> = [];
        const prepared = mode === 'static' ? [] : beats.map(prepareBeat);
        const typing = mode === 'static' ? null : prepareTyping(beats[0]!);
        let snap: ReturnType<typeof setupSnap> | null = null;
        let observer: IntersectionObserver | null = null;

        /* ---------- pin: one master timeline, five labels ---------- */
        if (mode === 'pin') {
          const header = document.querySelector<HTMLElement>('[data-header]');
          const topOffset = () => {
            const nav = header?.offsetHeight ?? 76;
            const slack = window.innerHeight - nav - stage.offsetHeight;
            return Math.round(nav + clamp(slack / 2, 16, 72));
          };
          // One master timeline: the first beat's entrance (before the pin) then the four changes of scene.
          // Stop i sits at T0 + i; all of it is mapped onto the scroll linearly, one SEGMENT_VH per unit.
          const T0 = ENTER;
          const total = T0 + last + TAIL;
          const segment = () => window.innerHeight * SEGMENT_VH;
          const stopLabels = ['brief', 'needs', 'room', 'phone', 'sleep'].slice(0, beats.length);
          let active = 0;

          // the clock follows the day only while the scene changes: an ease through each crossover, flat at the stops
          const dayAt = (u: number) => {
            const j = Math.min(last, Math.floor(u + 1e-6));
            const f = clamp((u - j - HOLD) / (1 - 2 * HOLD));
            return Math.min(last, j + f * f * (3 - 2 * f));
          };

          const apply = (u: number) => {
            clock?.render(dayAt(u));
            // the two beats a crossover is between (one, at a stop) stay rendered; the rest, like the live room window, can rest
            const lo = Math.floor(u + 1e-4);
            const hi = Math.ceil(u - 1e-4);
            beats.forEach((beat, index) => beat.classList.toggle('is-near', index >= lo && index <= hi));
            const next = Math.round(clamp(u, 0, last));
            if (next === active) return;
            beats.forEach((beat, index) => {
              beat.classList.toggle('is-active', index === next);
              setLive(index, index === next);
            });
            active = next;
          };

          // The clock reads the playhead from a proxy tween and paints from the ticker. ScrollTrigger re-renders the
          // timeline with callbacks suppressed after a refresh, so onUpdate alone could leave the clock behind the scene.
          const playhead = { u: 0 };
          let painted = -1;
          const paint = () => {
            if (playhead.u === painted) return;
            painted = playhead.u;
            apply(playhead.u);
          };
          gsap.ticker.add(paint);
          cleanups.push(() => gsap.ticker.remove(paint));

          const master = gsap.timeline({ defaults: { ease: 'none' } });
          const enters = beats.map((beat, index) =>
            buildEnter(beat, prepared[index]!.text, index === 0 ? (typing?.lines ?? []) : [], index === 0 ? 'intro' : 'pin', {
              prev: beats[index - 1] ?? null,
              // the bill grows out of the brief's own line, so those two cards must not drift apart
              drift: index === 1 ? 0 : undefined,
            }),
          );
          master.add(enters[0]!, 0); // the brief writes itself while the stage rises into place
          master.to(playhead, { u: last, duration: last }, T0);

          for (let j = 0; j < last; j++) {
            const exit = buildExit(beats[j]!, prepared[j]!.text, { drift: j === 0 ? 0 : undefined });
            exit.duration(EXIT_LEN);
            master.add(exit, T0 + j + EXIT_AT);
            const enter = enters[j + 1]!;
            enter.duration(ENTER_LEN);
            master.add(enter, T0 + j + ENTER_AT);
            // the event line under the clock rolls out and the next one rolls in
            if (clock?.eventEls.length) {
              master.fromTo(clock.eventEls, { opacity: 1, y: 0 }, { opacity: 0, y: -8, duration: 0.16, immediateRender: false }, T0 + j + 0.3);
              master.fromTo(clock.eventEls, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.18, immediateRender: false }, T0 + j + 0.52);
            }
          }
          master.to({}, { duration: TAIL }, T0 + last);
          stopLabels.forEach((name, index) => master.addLabel(name, T0 + index));

          section!.classList.add('is-ready');
          const story = ScrollTrigger.create({
            id: 'day-story',
            trigger: track,
            start: () => `top top+=${topOffset()}`,
            end: () => `+=${Math.round(segment() * total)}`,
            pin: stage,
            pinSpacing: true,
            scrub: 0.6,
            animation: master,
            anticipatePin: 1,
            invalidateOnRefresh: true,
            toggleClass: { targets: section!, className: 'is-playing' },
            onRefresh: (self) => {
              clock?.measure();
              clock?.render(playhead.u);
              if (import.meta.env.DEV) {
                section!.dataset.pinStart = String(Math.round(self.start));
                section!.dataset.pinEnd = String(Math.round(self.end));
              }
            },
          });

          const stopPositions = () => stopLabels.map((label) => story.labelToScroll(label));
          const noSnap = import.meta.env.DEV && new URLSearchParams(window.location.search).has('nosnap');
          snap = setupSnap(story, stopPositions, !noSnap && !window.matchMedia('(pointer: coarse)').matches);
          hitButtons.forEach((button) => {
            const onClick = () => snap?.goTo(Number(button.dataset.stopHit));
            button.addEventListener('click', onClick);
            cleanups.push(() => button.removeEventListener('click', onClick));
          });

          apply(0);
          setLive(0, true);
        } else {
          /* ---------- flow and static: the beats stack ---------- */
          beats.forEach((beat, index) => {
            beat.classList.toggle('is-active', false);
            if (mode === 'flow') {
              const enter = buildEnter(beat, prepared[index]!.text, index === 0 ? (typing?.lines ?? []) : [], 'flow');
              ScrollTrigger.create({
                trigger: beat,
                start: 'top 86%',
                end: 'top 36%',
                scrub: 0.6,
                animation: enter,
              });
            }
          });

          // the clock follows the beat nearest an anchor line: piecewise between the beats' centres
          let centres: number[] = [];
          const measure = () => {
            centres = beats.map((beat) => {
              const rect = beat.getBoundingClientRect();
              return rect.top + window.scrollY + rect.height / 2;
            });
            clock?.measure();
          };
          const place = () => {
            if (!centres.length) return;
            const anchor = window.scrollY + window.innerHeight * ANCHOR;
            let u = 0;
            for (let i = 0; i < last; i++) {
              const a = centres[i]!;
              const b = centres[i + 1]!;
              if (anchor >= b) u = i + 1;
              else {
                if (anchor > a) u = i + (anchor - a) / Math.max(1, b - a);
                break;
              }
            }
            clock?.render(Math.round(clamp(u, 0, last)));
          };
          ScrollTrigger.create({
            trigger: beatsEl,
            start: 'top bottom',
            end: 'bottom top',
            invalidateOnRefresh: true,
            onRefresh: () => {
              measure();
              place();
            },
            onUpdate: place,
          });

          hitButtons.forEach((button) => {
            const onClick = () => {
              const index = Number(button.dataset.stopHit);
              const y = (centres[index] ?? 0) - window.innerHeight * ANCHOR;
              const lenis = getSmoothScroll();
              if (lenis) lenis.scrollTo(y, { duration: 0.9 });
              else window.scrollTo({ top: y });
            };
            button.addEventListener('click', onClick);
            cleanups.push(() => button.removeEventListener('click', onClick));
          });

          observer = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                const index = beats.indexOf(entry.target as HTMLElement);
                if (index >= 0) setLive(index, entry.isIntersecting);
              }
            },
            { threshold: 0.4 },
          );
          beats.forEach((beat) => observer?.observe(beat));
        }

        return () => {
          snap?.destroy();
          observer?.disconnect();
          cleanups.forEach((fn) => fn());
          prepared.forEach((item) => item.restore());
          typing?.restore();
          clock?.destroy();
          beats.forEach((beat, index) => {
            beat.classList.remove('is-live', 'is-near');
            beat.classList.toggle('is-active', index === 0);
            beat.querySelectorAll('.is-typing').forEach((node) => node.classList.remove('is-typing'));
            setLive(index, false);
          });
          section!.classList.remove('is-pinned', 'is-sticky', 'is-ready', 'is-playing');
        };
      },
    );
  }

  const start = () => {
    build();
    ScrollTrigger.sort();
    ScrollTrigger.refresh();
  };

  // Text is measured into lines, so wait for the fonts; the demo islands first, so GSAP never races their hydration.
  void Promise.all([whenHydrated(section), document.fonts?.ready]).then(() => {
    window.requestAnimationFrame(start);

    // A new width means new line breaks: rebuild (breakpoint changes are handled by matchMedia itself).
    let timer = 0;
    window.addEventListener('resize', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (window.innerWidth === builtWidth) return;
        mm?.revert();
        start();
      }, 300);
    });
  });
}
