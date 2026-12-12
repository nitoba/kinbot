import type { ScrollTrigger } from 'gsap/ScrollTrigger';
import { getSmoothScroll } from '../../lib/smooth-scroll';

/**
 * Gentle snapping to the day's stops, so a reader never rests between two scenes.
 *
 * ScrollTrigger's own `snap` writes the scroll position every frame and fights Lenis, so the snap
 * is done with Lenis itself: once the scroll has settled, glide to the stop the reader was heading for.
 * Moving down a little past a stop carries on to the next one, moving up a little carries back, and a
 * wheel, key or touch during the glide hands control straight back.
 */

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

export interface Snap {
  goTo: (index: number) => void;
  destroy: () => void;
}

export function setupSnap(st: ScrollTrigger, stopPositions: () => number[], auto: boolean): Snap {
  const lenis = getSmoothScroll();
  let timer = 0;
  let gliding = false;
  let glideTimer = 0;
  let direction = 1;
  let lastY = lenis?.scroll ?? window.scrollY;

  const currentY = () => lenis?.scroll ?? window.scrollY;

  const glideTo = (y: number) => {
    const distance = Math.abs(y - currentY());
    if (distance < 2) return;
    const seconds = clamp((distance / window.innerHeight) * 0.9, 0.35, 0.85);
    gliding = true;
    window.clearTimeout(glideTimer);
    glideTimer = window.setTimeout(() => (gliding = false), seconds * 1000 + 250);
    if (lenis) {
      lenis.scrollTo(y, {
        duration: seconds,
        easing: easeOut,
        onComplete: () => {
          gliding = false;
          window.clearTimeout(glideTimer);
        },
      });
    } else {
      window.scrollTo({ top: y, behavior: 'smooth' });
    }
  };

  const settle = () => {
    if (gliding || !auto) return;
    const y = currentY();
    if (y < st.start - 4 || y > st.end + 4) return;

    const stops = stopPositions();
    const last = stops.length - 1;
    if (last < 1) return;

    let i = 0;
    while (i < last && y >= (stops[i + 1] ?? Infinity)) i++;
    if (i >= last) return glideTo(stops[last] ?? y);

    const a = stops[i] ?? 0;
    const b = stops[i + 1] ?? a + 1;
    const f = (y - a) / Math.max(1, b - a);
    const target = direction >= 0 ? (f > 0.18 ? i + 1 : i) : f < 0.82 ? i : i + 1;
    glideTo(stops[target] ?? y);
  };

  // Settled = no wheel, key or touch for a moment and the smoothing tail has nearly died out. Waiting for Lenis to
  // converge to the last pixel takes over a second, which feels like the page ignoring the reader.
  let lastInput = 0;
  const watch = () => {
    const quiet = performance.now() - lastInput > 110;
    const slow = Math.abs(lenis?.velocity ?? 0) < 3;
    if (!quiet || (lenis && !slow)) return;
    window.clearInterval(timer);
    timer = 0;
    settle();
  };

  const onScroll = () => {
    const y = currentY();
    if (!gliding && y !== lastY) direction = y > lastY ? 1 : -1;
    lastY = y;
    if (gliding || !auto || timer) return;
    timer = window.setInterval(watch, 50);
  };

  const interrupt = () => {
    gliding = false;
    lastInput = performance.now();
  };

  const off = lenis ? lenis.on('scroll', onScroll) : null;
  if (!lenis) window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('wheel', interrupt, { passive: true });
  window.addEventListener('touchstart', interrupt, { passive: true });
  window.addEventListener('keydown', interrupt);
  window.addEventListener('touchmove', interrupt, { passive: true });

  return {
    goTo(index) {
      const y = stopPositions()[index];
      if (y !== undefined) glideTo(y);
    },
    destroy() {
      window.clearInterval(timer);
      window.clearTimeout(glideTimer);
      off?.();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', interrupt);
      window.removeEventListener('touchstart', interrupt);
      window.removeEventListener('keydown', interrupt);
      window.removeEventListener('touchmove', interrupt);
    },
  };
}
