import { useCallback, useEffect, useRef, useState } from 'react';
import { face } from '../../lib/crew';
import { eyeAnchors } from './eyes.generated';
import type { Dictionary } from '../../i18n/types';
import type { BotConfig, BotHandle, BotId, Override } from './bots';

interface Props {
  bot: BotConfig;
  labels: Dictionary['hero'];
  reduced: React.MutableRefObject<boolean>;
  register: (id: BotId, handle: BotHandle) => void;
}

/**
 * One bot of the crew stage. The wrappers are layered so every motion owns one:
 * hero-bot (place + pointer parallax) > hero-rig (scroll choreography) > hero-pop (load-in + breathing)
 * > hero-flex (velocity squash) > hero-shuffle (poked too much) > button > lift (hover) > body (poke squash).
 */
export function HeroBot({ bot, labels, reduced, register }: Props) {
  const [override, setOverride] = useState<Override | null>(null);
  const [bubble, setBubble] = useState<{ text: string; leaving: boolean } | null>(null);
  const [shuffle, setShuffle] = useState(0);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLSpanElement>(null);
  const eyesRef = useRef<HTMLSpanElement>(null);
  const presses = useRef<number[]>([]);
  const annoyed = useRef(false);
  const timers = useRef<number[]>([]);
  const poseTimer = useRef<number | null>(null);
  const handle = useRef<BotHandle>({
    rect: null,
    button: null,
    eyes: null,
    cur: { ex: 0, ey: 0, lean: 0 },
    blink: () => {},
    yawn: () => {},
    busy: () => false,
  });

  const key = `${bot.mood}-${bot.shape}`;
  const anchor = eyeAnchors[key];

  const later = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timers.current.push(id);
    return id;
  }, []);

  const showBubble = useCallback(
    (text: string, ms: number) => {
      setBubble({ text, leaving: false });
      later(() => setBubble((current) => (current ? { ...current, leaving: true } : current)), ms - 160);
      later(() => setBubble(null), ms);
    },
    [later],
  );

  const clearPose = useCallback(() => {
    if (poseTimer.current) window.clearTimeout(poseTimer.current);
    poseTimer.current = null;
  }, []);

  const squash = useCallback(() => {
    const body = bodyRef.current;
    if (!body || reduced.current || !body.animate) return;
    body.getAnimations().forEach((animation) => animation.cancel());
    const spring = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
    body.animate(
      [
        { transform: 'translateY(0) scale(1, 1)', easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        { transform: 'translateY(5px) scale(1.06, 0.9)', offset: 0.35, easing: spring },
        { transform: 'translateY(-4px) scale(0.98, 1.06)', offset: 0.7, easing: spring },
        { transform: 'translateY(0) scale(1, 1)' },
      ],
      { duration: 260 },
    );
  }, [reduced]);

  /** A ripple on the floor and a few sparks in the bot's colour: the poke is felt, not only seen. */
  const burst = useCallback(() => {
    const button = buttonRef.current;
    const stage = button?.closest<HTMLElement>('.crew-stage');
    const layer = stage?.querySelector<HTMLElement>('[data-sparks]');
    if (!button || !stage || !layer || reduced.current || !layer.animate) return;
    stage
      .querySelector<HTMLElement>(`[data-ring="${bot.id}"] .hero-ring-poke`)
      ?.animate(
        [
          { opacity: 0.9, transform: 'scale(0.35)' },
          { opacity: 0, transform: 'scale(1.75)' },
        ],
        { duration: 640, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
      );
    if (layer.childElementCount > 24) return;
    const box = stage.getBoundingClientRect();
    const k = box.width / stage.offsetWidth || 1;
    const rect = button.getBoundingClientRect();
    const cx = (rect.left + rect.width / 2 - box.left) / k;
    const cy = (rect.top + rect.height * 0.46 - box.top) / k;
    const reach = (rect.width / k) * 0.5;
    for (let i = 0; i < 7; i++) {
      const spark = document.createElement('i');
      spark.className = 'hero-spark';
      const size = 3.5 + Math.random() * 3;
      spark.style.cssText = `left:${cx}px;top:${cy}px;width:${size}px;height:${size}px;background:${bot.tone}`;
      layer.appendChild(spark);
      const angle = -Math.PI * (0.08 + 0.84 * ((i + Math.random() * 0.6) / 7));
      const dist = reach * (0.7 + Math.random() * 0.6);
      const dx = Math.cos(angle) * dist;
      const dy = Math.sin(angle) * dist;
      const run = spark.animate(
        [
          { transform: 'translate(-50%, -50%) scale(0.4)', opacity: 0 },
          { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.14 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0.3)`, opacity: 0 },
        ],
        { duration: 520 + Math.random() * 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' },
      );
      run.onfinish = () => spark.remove();
    }
  }, [bot.id, bot.tone, reduced]);

  const poke = useCallback(
    (event: React.MouseEvent) => {
      if (annoyed.current) return;
      const now = performance.now();
      presses.current = presses.current.filter((time) => now - time < 3000);
      presses.current.push(now);
      squash();
      burst();
      clearPose();
      timers.current.forEach((id) => window.clearTimeout(id));
      timers.current = [];

      if (presses.current.length >= 5) {
        presses.current = [];
        annoyed.current = true;
        setOverride('suspicious');
        showBubble(labels.tooMuch, 4000);
        if (!reduced.current) {
          const rect = buttonRef.current?.getBoundingClientRect();
          const centre = rect ? rect.left + rect.width / 2 : 0;
          const from = event.detail === 0 ? window.innerWidth / 2 : event.clientX;
          setShuffle(from < centre ? 12 : -12);
        }
        later(() => {
          annoyed.current = false;
          setOverride(null);
          setShuffle(0);
        }, 4000);
        return;
      }

      setOverride('surprised');
      showBubble(labels.hey, 1200);
      later(() => setOverride(null), 1200);
    },
    [burst, clearPose, labels.hey, labels.tooMuch, later, reduced, showBubble, squash],
  );

  useEffect(() => {
    const h = handle.current;
    h.rect = buttonRef.current;
    h.button = buttonRef.current;
    h.eyes = eyesRef.current;
    h.busy = () => annoyed.current || override !== null || poseTimer.current !== null;
    h.blink = () => {
      const eyes = eyesRef.current;
      if (!eyes) return;
      eyes.classList.add('is-blink');
      eyes.setAttribute('data-blinking', '');
      window.setTimeout(() => {
        eyes.removeAttribute('data-blinking');
        window.setTimeout(() => eyes.classList.remove('is-blink'), 120);
      }, 130);
    };
    h.yawn = () => {
      setOverride('drowsy');
      poseTimer.current = window.setTimeout(() => {
        poseTimer.current = null;
        setOverride((current) => (current === 'drowsy' ? null : current));
      }, 1500);
      const body = bodyRef.current;
      if (body?.animate && !reduced.current) {
        body.animate(
          [
            { transform: 'scale(1, 1)' },
            { transform: 'scale(1.04, 0.96)', offset: 0.4 },
            { transform: 'scale(1, 1)' },
          ],
          { duration: 900, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        );
      }
    };
    register(bot.id, h);
  });

  useEffect(
    () => () => {
      timers.current.forEach((id) => window.clearTimeout(id));
      if (poseTimer.current) window.clearTimeout(poseTimer.current);
    },
    [],
  );

  return (
    <div
      className="hero-bot"
      data-bot={bot.id}
      data-depth={bot.id === 'lia' || bot.id === 'dev' ? '0.7' : '0.45'}
      style={
        {
          '--dl': bot.desk.l,
          '--dt': bot.desk.t,
          '--dw': bot.desk.w,
          '--pl': bot.phone.l,
          '--pt': bot.phone.t,
          '--pw': bot.phone.w,
          '--fy': bot.feet,
        } as React.CSSProperties
      }
    >
      <div className="hero-rig" data-rig={bot.id}>
        <div className="hero-pop" style={{ '--n': bot.n } as React.CSSProperties}>
          <div className="hero-flex" data-flex={bot.id} data-lag={bot.id === 'lia' || bot.id === 'dev' ? 3 : 6}>
            <div className="hero-shuffle" style={{ '--shuffle': `${shuffle}px` } as React.CSSProperties}>
              {bubble && (
                <div
                  className="hero-bubble"
                  data-bot={bot.id}
                  style={{ '--bt': bot.id === 'lia' || bot.id === 'nina' ? '-44px' : '-4px' } as React.CSSProperties}
                  data-leaving={bubble.leaving ? '' : undefined}
                  aria-hidden="true"
                >
                  {bubble.text}
                </div>
              )}
              <button
                ref={buttonRef}
                type="button"
                className="hero-bot-button"
                aria-label={`${bot.name}: ${labels.crew[bot.id]}`}
                onClick={poke}
              >
                <span className="hero-bot-lift">
                  <span ref={bodyRef} className="hero-bot-body">
                    <span
                      className="hero-bot-sil"
                      aria-hidden="true"
                      style={{ '--sw': bot.sil.w, '--sh': bot.sil.h, '--sr': bot.sil.r } as React.CSSProperties}
                    />
                    {override || !anchor ? (
                      <img
                        key={override ?? 'rest'}
                        className="hero-bot-img"
                        src={face(override ?? bot.mood, bot.shape)}
                        alt=""
                        width={190}
                        height={190}
                        draggable={false}
                      />
                    ) : (
                      <>
                        <img
                          className="hero-bot-img"
                          src={`/assets/faces/split/${key}-base.png`}
                          alt=""
                          width={190}
                          height={190}
                          draggable={false}
                          fetchPriority="high"
                        />
                        <span
                          ref={eyesRef}
                          className="hero-bot-eyes"
                          aria-hidden="true"
                          style={
                            {
                              '--eyes': `url(/assets/faces/split/${key}-eyes.png)`,
                              '--ox': `${anchor.cx}%`,
                              '--oy': `${anchor.cy}%`,
                            } as React.CSSProperties
                          }
                        />
                      </>
                    )}
                  </span>
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
