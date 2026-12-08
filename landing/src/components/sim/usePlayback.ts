import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface Playback {
  /** True only while the scene should be advancing its clock. */
  playing: boolean;
  /** The slot says (or the viewport shows) that this scene is the one on screen. */
  active: boolean;
  reduced: boolean;
}

/**
 * Plays only while active: `data-active="true"` on the closest `.sim-slot` wins when the attribute exists,
 * otherwise the slot (or the root) must be at least 40% visible. Pauses with the tab and resumes in place.
 * `prefers-reduced-motion: reduce` never plays: the scene shows its finished state.
 */
export function usePlayback(rootRef: RefObject<HTMLElement | null>, activeProp?: boolean): Playback {
  const [slotActive, setSlotActive] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [reduced, setReduced] = useState(false);

  useIso(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const sync = () => setHidden(document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const slot = root.closest<HTMLElement>('.sim-slot');

    if (slot?.hasAttribute('data-active')) {
      const read = () => setSlotActive(slot.getAttribute('data-active') === 'true');
      read();
      const mo = new MutationObserver(read);
      mo.observe(slot, { attributes: true, attributeFilter: ['data-active'] });
      return () => mo.disconnect();
    }

    const target = slot ?? root;
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (!e) return;
        // A slot taller than the screen can never be 40% visible, so count the viewport too.
        const share = e.intersectionRect.height / Math.max(1, Math.min(e.boundingClientRect.height, window.innerHeight));
        setSlotActive(e.isIntersecting && (e.intersectionRatio >= 0.4 || share >= 0.4));
      },
      { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1] },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [rootRef]);

  const active = activeProp ?? slotActive;
  return { playing: active && !hidden && !reduced, active, reduced };
}
