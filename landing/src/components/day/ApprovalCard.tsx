import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Hand, MousePointerClick } from 'lucide-react';
import { face } from '../../lib/crew';
import type { Beat } from '../../i18n/types';

type Decision = 'idle' | 'approved' | 'declined';

const IDLE_MS = 6000;
const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;
const EASE_IN = [0.4, 0, 1, 1] as const;

/**
 * The 11:20 approval demo: the Lia card, the "Needs you" list and the Try tip.
 * Enter approves, Esc says not now, but only while this beat is the one on screen.
 */
export function ApprovalCard({ approval }: { approval: NonNullable<Beat['approval']> }) {
  const reduced = Boolean(useReducedMotion());
  const [decision, setDecision] = useState<Decision>('idle');
  const [pressed, setPressed] = useState<Decision>('idle');
  const [nudge, setNudge] = useState(false);
  const [live, setLive] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const nudged = useRef(false);
  const timers = useRef<number[]>([]);

  const later = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timers.current.push(id);
    return id;
  }, []);

  // Warm the faces the demo swaps to, so the fold never waits on a download.
  useEffect(() => {
    for (const mood of ['excited', 'shy', 'curious']) {
      const image = new Image();
      image.src = face(mood, 'drop');
    }
  }, []);

  // "Live" means this beat is the one the visitor is looking at.
  useEffect(() => {
    const host = hostRef.current;
    const beat = host?.closest<HTMLElement>('[data-beat]');
    const section = host?.closest<HTMLElement>('[data-day-section]');
    if (!host || !beat) return;
    // tells the scroll script it may animate this island's nodes without racing React's hydration
    host.dataset.hydrated = 'true';

    let visible = false;
    const compute = () => {
      const pinned = section?.classList.contains('is-pinned');
      setLive(pinned ? beat.classList.contains('is-active') : visible);
    };

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        compute();
      },
      { threshold: 0.45 },
    );
    io.observe(beat);

    const mo = new MutationObserver(compute);
    mo.observe(beat, { attributes: true, attributeFilter: ['class'] });
    if (section) mo.observe(section, { attributes: true, attributeFilter: ['class'] });
    compute();

    return () => {
      io.disconnect();
      mo.disconnect();
    };
  }, []);

  const decide = useCallback(
    (next: Exclude<Decision, 'idle'>) => {
      setNudge(false);
      setPressed(next);
      later(() => {
        setDecision(next);
        setPressed('idle');
      }, reduced ? 0 : 110);
    },
    [later, reduced],
  );

  const reset = useCallback(() => {
    setDecision('idle');
    setNudge(false);
  }, []);

  // Enter approves, Esc declines.
  useEffect(() => {
    if (!live || decision !== 'idle' || pressed !== 'idle') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.key === 'Enter') {
        if (target?.closest('a, button')) return;
        event.preventDefault();
        decide('approved');
      } else if (event.key === 'Escape') {
        event.preventDefault();
        decide('declined');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, decision, pressed, decide]);

  // Idle for 6 s on screen: Lia looks over and the Try tip wiggles back. Once.
  useEffect(() => {
    if (!live || decision !== 'idle' || nudged.current) return;
    const id = window.setTimeout(() => {
      nudged.current = true;
      setNudge(true);
    }, IDLE_MS);
    return () => window.clearTimeout(id);
  }, [live, decision]);

  useEffect(() => {
    if (!nudge) return;
    const id = window.setTimeout(() => setNudge(false), 4800);
    return () => window.clearTimeout(id);
  }, [nudge]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((id) => window.clearTimeout(id));
  }, []);

  const done = decision !== 'idle';
  const approved = decision === 'approved';
  const dur = (ms: number) => (reduced ? 0 : ms / 1000);

  return (
    <div className="dy-appr" ref={hostRef} data-decision={decision}>
      <div className="dy-appr-main">
        <AnimatePresence mode="wait" initial={false}>
          {!done ? (
            <motion.div
              key="card"
              className="dy-appr-card fin"
              exit={{ opacity: 0, scale: reduced ? 1 : 0.98, y: reduced ? 0 : -6 }}
              transition={{ duration: dur(120), ease: EASE_IN }}
            >
              <div className="dy-appr-head">
                <span className="dy-appr-face">
                  <img src={face(nudge ? 'curious' : 'waiting', 'drop')} alt="" width={36} height={36} draggable={false} />
                </span>
                <span className="dy-appr-title">{approval.cardTitle}</span>
                <span className="dy-spacer" />
                <span className="dy-appr-time">{approval.cardTime}</span>
              </div>

              <dl className="dy-bill">
                {approval.details.map((detail, index) => (
                  <div className="dy-bill-row" key={detail.key}>
                    <dt>{detail.key}</dt>
                    <dd className={index === 1 ? 'is-amount' : undefined}>{detail.value}</dd>
                  </div>
                ))}
              </dl>

              <p className="dy-appr-why">{approval.why}</p>

              <div className="dy-appr-actions">
                <button
                  type="button"
                  className={`dy-btn dy-btn-approve ${pressed === 'approved' ? 'is-pressed' : ''}`}
                  onClick={() => decide('approved')}
                >
                  {approval.approve}
                  <span className="dy-btn-key">{approval.approveKey}</span>
                </button>
                <button
                  type="button"
                  className={`dy-btn dy-btn-decline ${pressed === 'declined' ? 'is-pressed' : ''}`}
                  onClick={() => decide('declined')}
                >
                  {approval.decline}
                  <span className="dy-btn-key">{approval.declineKey}</span>
                </button>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={decision}
              className={`dy-appr-done ${approved ? 'is-approved' : 'is-declined'}`}
              initial={reduced ? false : { opacity: 0, y: 8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: dur(240), ease: EASE_OUT }}
              role="status"
            >
              <motion.span
                className="dy-appr-done-face"
                initial={reduced ? false : approved ? { scale: 0.7, rotate: -10, y: 4 } : { scale: 1, rotate: 0, y: 0 }}
                animate={
                  reduced
                    ? { scale: 1, rotate: 0, y: 0 }
                    : approved
                      ? { scale: [0.7, 1.12, 1], rotate: [-10, 8, 0], y: [4, -10, 0] }
                      : { scale: [1, 0.96, 1], rotate: [0, -7, 5, -3, 0], y: [0, 3, 0] }
                }
                transition={{ duration: dur(approved ? 520 : 640), ease: EASE_OUT, delay: dur(120) }}
              >
                <img
                  src={face(approved ? 'excited' : 'shy', 'drop')}
                  alt=""
                  width={56}
                  height={56}
                  draggable={false}
                />
              </motion.span>
              <span className="dy-appr-done-text">
                <span className="dy-appr-done-title">{approved ? approval.approvedTitle : approval.declinedTitle}</span>
                <span className="dy-appr-done-sub">{approved ? approval.approvedSub : approval.declinedSub}</span>
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        {done && (
          <button type="button" className="dy-appr-reset" onClick={reset}>
            {approval.reset}
          </button>
        )}
      </div>

      <AnimatePresence>
        {nudge && !done && (
          <motion.div
            className="dy-appr-bubble"
            initial={reduced ? false : { opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: dur(220), ease: [0.34, 1.56, 0.64, 1] }}
          >
            {approval.idleBubble}
          </motion.div>
        )}
      </AnimatePresence>

      <aside className="dy-appr-needs" aria-label={approval.needsTitle}>
        <div className="dy-needs-head">
          <Hand size={15} aria-hidden="true" />
          <span className="dy-needs-title">{approval.needsTitle}</span>
          <span className="dy-needs-count">{approved ? '0' : approval.needsCount}</span>
        </div>

        {/* the wrapper carries the scroll entrance; the item keeps its own resolved state */}
        <div className="dy-needs-fx">
          <div className={`dy-needs-item ${approved ? 'is-resolved' : ''}`}>
            <img src={face('waiting', 'drop')} alt="" width={28} height={28} draggable={false} />
            <span className="dy-needs-item-text">
              <span className="dy-needs-item-title">{approval.needsItem}</span>
              <span className="dy-needs-item-meta">{approval.needsMeta}</span>
            </span>
          </div>
        </div>

        {approval.needsQuiet.map((label, index) => (
          <div className="dy-quiet" key={label}>
            <img
              src={face(['working', 'happy', 'working'][index] ?? 'working', (['hex', 'sphere', 'tablet'] as const)[index] ?? 'hex')}
              alt=""
              width={22}
              height={22}
              draggable={false}
            />
            <span>{label}</span>
          </div>
        ))}

        <p className="dy-needs-note">{approval.needsNote}</p>
      </aside>

      <span className="dy-appr-tip-slot">
        <span className={`dy-appr-tip ${nudge ? 'is-wiggle' : ''} ${done ? 'is-gone' : ''}`}>
          <MousePointerClick size={15} aria-hidden="true" />
          {approval.tip}
        </span>
      </span>
    </div>
  );
}
