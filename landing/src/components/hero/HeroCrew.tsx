import { useCallback, useEffect, useRef, useState } from 'react';
import { Pointer } from 'lucide-react';
import { face } from '../../lib/crew';
import { bots, PHONE_PILL, type BotHandle, type BotId } from './bots';
import { HeroBot } from './HeroBot';
import { startHeroLife } from './hero-life';
import type { Dictionary } from '../../i18n/types';

interface Props {
  hero: Dictionary['hero'];
}

function useReducedMotion() {
  const ref = useRef(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    ref.current = query.matches;
    const onChange = () => {
      ref.current = query.matches;
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return ref;
}

/** What is on the floor under a bot: a contact shadow, the load-in ripple, the ripple the scroll hops make, and the poke ripple. */
function Foot({ id, l, w, pl, pw, tone, n }: { id: string; l: string; w: string; pl: string; pw: string; tone: string; n: number }) {
  return (
    <div
      className="hero-ring"
      data-ring={id}
      aria-hidden="true"
      style={{ '--dl': l, '--dw': w, '--pl': pl, '--pw': pw, '--tone': tone, '--n': n } as React.CSSProperties}
    >
      <span className="hero-ring-glow" />
      <span className="hero-ring-shadow" />
      <span className="hero-ring-in" />
      <span className="hero-ring-hit" />
      <span className="hero-ring-poke" />
    </div>
  );
}

export function HeroCrew({ hero }: Props) {
  const reduced = useReducedMotion();
  const [ready, setReady] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const handles = useRef<Partial<Record<BotId, BotHandle>>>({});

  const register = useCallback((id: BotId, handle: BotHandle) => {
    handles.current[id] = handle;
  }, []);

  // status pills wait for the renders
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const imgs = Array.from(stage.querySelectorAll<HTMLImageElement>('.hero-bot-img'));
    const timeout = window.setTimeout(() => setReady(true), 2500);
    Promise.all(
      imgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              img.addEventListener('load', () => resolve(), { once: true });
              img.addEventListener('error', () => resolve(), { once: true });
            }),
      ),
    ).then(() => setReady(true));
    return () => window.clearTimeout(timeout);
  }, []);

  // preload the poke faces so the swap never flashes
  useEffect(() => {
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    const run = () => {
      for (const bot of bots) {
        for (const mood of ['surprised', 'suspicious', 'drowsy']) {
          const image = new Image();
          image.src = face(mood, bot.shape);
        }
      }
    };
    if (idle) idle(run);
    else window.setTimeout(run, 600);
  }, []);

  // eyes, lean, pointer parallax, squash with the scroll speed, idle blink or yawn
  useEffect(() => {
    const stage = stageRef.current;
    const hero = stage?.closest<HTMLElement>('.hero');
    if (!stage || !hero) return;
    return startHeroLife({
      hero,
      stage,
      handles: () => Object.values(handles.current).filter(Boolean) as BotHandle[],
      reduced,
    });
  }, [reduced]);

  // the scroll choreography loads after the first paint
  useEffect(() => {
    const stage = stageRef.current;
    const hero = stage?.closest<HTMLElement>('.hero');
    if (!stage || !hero) return;
    let cancelled = false;
    let cleanup = () => {};
    import('./hero-scroll').then(({ initHeroScroll }) => {
      if (!cancelled) cleanup = initHeroScroll(hero);
    });
    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  return (
    <div ref={stageRef} className="crew-stage" data-stage data-ready={ready ? 'true' : 'false'}>
      <div className="hero-pad" data-pad aria-hidden="true">
        <span className="hero-pad-glow" />
        {Array.from({ length: 7 }, (_, row) => (
          <span key={row} className="hero-pad-row" data-pad-row style={{ '--gap': `${16 + row * 4}px` } as React.CSSProperties} />
        ))}
      </div>
      <div className="hero-floor" data-depth="-0.2" aria-hidden="true" />
      <div className="hero-floor-hot" data-floor-hot aria-hidden="true" />
      <div className="hero-sweep" data-sweep aria-hidden="true" />

      {bots.map((bot) => (
        <Foot key={bot.id} id={bot.id} l={bot.desk.l} w={bot.desk.w} pl={bot.phone.l} pw={bot.phone.w} tone={bot.tone} n={bot.n} />
      ))}
      <Foot id="porcelana" l="39.17%" w="21.67%" pl="34.87%" pw="30.26%" tone="var(--accent)" n={0} />

      <div className="hero-crew-row" data-row>
        {bots.map((bot) => (
          <HeroBot key={bot.id} bot={bot} labels={hero} reduced={reduced} register={register} />
        ))}

        <div className="hero-porcelana" data-crew="porcelana" data-depth="1" style={{ '--fy': '91.5%' } as React.CSSProperties}>
          <div className="hero-rig" data-rig="porcelana">
            <div className="hero-pop" style={{ '--n': 0 } as React.CSSProperties}>
              <div className="hero-flex" data-flex="porcelana" data-lag="0">
                <img
                  src="/assets/banner/kinbot-celebrate.png"
                  alt=""
                  width={260}
                  height={260}
                  className="block h-auto w-full select-none"
                  draggable={false}
                />
              </div>
            </div>
          </div>
        </div>

        {bots.map((bot) => (
          <div
            key={`${bot.id}-pill`}
            className="hero-pill-rig"
            data-pill={bot.id}
            style={
              {
                '--dl': bot.deskPill.l,
                '--dt': bot.deskPill.t,
                '--pl': PHONE_PILL.l,
                '--pt': PHONE_PILL.t,
              } as React.CSSProperties
            }
          >
            <div className={`hero-pill${bot.id === 'lia' ? ' is-phone' : ''}`} style={{ '--n': bot.n } as React.CSSProperties}>
              <span className="hero-pill-dot" style={{ background: bot.dot }} />
              <span className="hero-pill-name">{bot.name}</span>
              <span className="hero-pill-state hero-pill-desk">{hero.crew[bot.id]}</span>
              {bot.id === 'lia' && <span className="hero-pill-state hero-pill-tap">{hero.tapToSee}</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="hero-sparks" data-sparks aria-hidden="true" />

      <p className="hero-hint" data-hint>
        <Pointer size={13} strokeWidth={1.75} aria-hidden="true" />
        {hero.poke}
      </p>
    </div>
  );
}
