import { useEffect, useMemo, useRef, useState } from 'react';
import '../../styles/sim.css';
import { makeT } from './copy';
import { ConnectScene } from './scenes/Connect';
import { HomeScene } from './scenes/Home';
import { RoomScene } from './scenes/Room';
import type { Locale, SceneId } from './types';
import { place, useBox, type Size } from './useFit';
import { usePlayback } from './usePlayback';

export interface AppSimProps {
  scene: SceneId;
  locale?: Locale;
  /** Optional override of the slot's `data-active` / visibility. */
  active?: boolean;
}

/** Native design widths: the scene is laid out this wide and scaled to the slot's width with a transform; the height follows the slot. */
const NATIVE: Record<SceneId, Size> = {
  home: { w: 1440, h: 900 },
  room: { w: 860, h: 500 },
  connect: { w: 800, h: 560 },
};
const NATIVE_COMPACT: Partial<Record<SceneId, Size>> = {
  connect: { w: 350, h: 520 },
};
const COMPACT_BELOW = 520;

function useFrozenAt(): number | null {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const raw = new URLSearchParams(window.location.search).get('simtime');
    const n = raw === null ? NaN : Number(raw);
    setAt(Number.isFinite(n) ? n : null);
  }, []);
  return at;
}

/**
 * A live simulation of the Kinbot app, built with real DOM, for the landing page.
 * Mount it inside `<div class="sim-slot" data-sim-slot="home|room|connect">`; it fills the slot,
 * plays only while the slot is active, and shows its finished state when motion is reduced.
 */
export default function AppSim({ scene, locale = 'en', active }: AppSimProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { box, ready } = useBox(rootRef);
  const { playing, reduced } = usePlayback(rootRef, active);
  const frozenAt = useFrozenAt();
  const t = useMemo(() => makeT(locale), [locale]);

  // The phone layout is for narrow AND tall slots; a narrow, wide-ish slot (365 x 255) is the desktop preview and scales the full layout down.
  const compact = box.w > 0 && box.w < COMPACT_BELOW && box.h > box.w * 0.9 && NATIVE_COMPACT[scene] !== undefined;
  const native = (compact ? NATIVE_COMPACT[scene] : undefined) ?? NATIVE[scene];
  const { k, w, h } = place(box, native);

  const sceneProps = { locale, playing, reduced, frozenAt, compact };
  return (
    <div
      ref={rootRef}
      className="sim-root"
      role="group"
      aria-label={t(`a11y.${scene}`)}
      data-scene={scene}
      data-ready={ready ? 'true' : undefined}
      data-playing={playing ? 'true' : 'false'}
      data-compact={compact ? 'true' : undefined}
      style={{ aspectRatio: `${native.w} / ${native.h}` }}
    >
      <div
        className="sim-stage"
        style={{ width: w, height: h, transform: `scale(${k})` }}
      >
        {scene === 'home' && <HomeScene {...sceneProps} />}
        {scene === 'room' && <RoomScene {...sceneProps} />}
        {scene === 'connect' && <ConnectScene {...sceneProps} />}
      </div>
    </div>
  );
}
