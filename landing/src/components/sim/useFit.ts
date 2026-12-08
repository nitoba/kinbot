import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export interface Size {
  w: number;
  h: number;
}
export interface Fit {
  /** Slot box in CSS px (0 until measured). */
  box: Size;
  ready: boolean;
}

/** Tracks the slot box. The stage is scaled from it with a transform, so the UI stays crisp at any width. */
export function useBox(rootRef: RefObject<HTMLElement | null>): Fit {
  const [fit, setFit] = useState<Fit>({ box: { w: 0, h: 0 }, ready: false });
  useIso(() => {
    const root = rootRef.current;
    if (!root) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const w = root.clientWidth;
      const h = root.clientHeight;
      setFit((prev) => (prev.ready && prev.box.w === w && prev.box.h === h ? prev : { box: { w, h }, ready: true }));
    };
    measure();
    const ro = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(measure);
    });
    ro.observe(root);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [rootRef]);
  return fit;
}

/**
 * Fill the box: the stage is scaled by WIDTH and its height is whatever the box needs at that scale,
 * so the scene's flex layout absorbs the extra or missing height in its main area, never in a blank band.
 * `native.h` is only the fallback while the box has no height yet.
 */
export function place(box: Size, native: Size) {
  const k = box.w > 0 ? box.w / native.w : 1;
  // +1 native px of overscan: a fractional scale must never leave a hairline of the root's background.
  const h = box.h > 0 ? Math.ceil(box.h / k) + 1 : native.h;
  return { k, w: native.w, h };
}
