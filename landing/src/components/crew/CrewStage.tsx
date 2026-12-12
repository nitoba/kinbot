import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react';
import { Brain, CalendarClock, Clock, Hand, KeyRound, Lock, Plug } from 'lucide-react';
import { face, shapeColor, type Mood as FaceMood, type Shape } from '../../lib/crew';
import type { Dictionary } from '../../i18n/types';

type Mood = 'working' | 'thinking' | 'waiting' | 'happy' | 'failed' | 'sleeping';
type PowerIcon = Dictionary['crew']['powers'][number]['icon'];

// Dot colors are the design's own (Pencil variables $green, $blue, $yellow, $red, $text-faint).
const moodColor: Record<Mood, string> = {
  working: '#00c972',
  thinking: '#1084fe',
  waiting: '#ff9800',
  happy: '#00c972',
  failed: '#ff263c',
  sleeping: '#626a7d',
};

// Moods that are still going on read with an ellipsis ("Working…"), the rest are states.
const ongoing: Mood[] = ['working', 'thinking', 'waiting'];

const powerIcons = {
  brain: Brain,
  clock: CalendarClock,
  lock: KeyRound,
  plug: Plug,
  hand: Hand,
};

// Hovering a power makes the preview act it out.
const act: Record<PowerIcon, { mood: Mood; badge?: 'clock' | 'lock' | 'plug' }> = {
  brain: { mood: 'thinking' },
  clock: { mood: 'working', badge: 'clock' },
  lock: { mood: 'working', badge: 'lock' },
  plug: { mood: 'working', badge: 'plug' },
  hand: { mood: 'waiting' },
};

const badgeIcons = { clock: Clock, lock: Lock, plug: Plug };

const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;

interface Props {
  shapes: Dictionary['crew']['shapes'];
  moods: Dictionary['crew']['moods'];
  powers: Dictionary['crew']['powers'];
  labels: Pick<Dictionary['crew'], 'try' | 'shape' | 'mood' | 'name' | 'preview'>;
}

export function CrewStage({ shapes, moods, powers, labels }: Props) {
  const [shape, setShape] = useState<Shape>('sphere');
  const [moodId, setMoodId] = useState<Mood>('working');
  const [name, setName] = useState(labels.preview);
  const [acting, setActing] = useState<number | null>(null);
  const reduced = useReducedMotion();
  // A shape tap squashes the face as it swaps in; a mood swap only cross-fades.
  const squash = useRef(false);
  const clear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(clear.current), []);

  // the 30 faces are a few KB each: have them ready so a tap never swaps in an empty frame
  useEffect(() => {
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    const run = () => {
      for (const s of shapes) for (const m of moods) new Image().src = face(m.id as FaceMood, s.id as Shape);
    };
    if (idle) idle(run);
    else window.setTimeout(run, 400);
  }, [shapes, moods]);

  const acted = acting === null ? null : act[powers[acting]?.icon ?? 'brain'];
  const previewMood: Mood = acted?.mood ?? moodId;
  const moodLabel = moods.find((mood) => mood.id === previewMood)?.label ?? moods[0]!.label;
  const statusText = `${moodLabel}${ongoing.includes(previewMood) ? '…' : ''}`;
  const displayName = name.trim() || labels.name;
  const BadgeIcon = acted?.badge ? badgeIcons[acted.badge] : null;

  function pickShape(next: Shape) {
    squash.current = next !== shape;
    setShape(next);
  }

  function pickMood(next: Mood) {
    squash.current = false;
    setMoodId(next);
  }

  function startActing(index: number, hold = false) {
    squash.current = false;
    clearTimeout(clear.current);
    setActing(index);
    // A tap has no hover to end it: let go after a moment.
    if (hold) clear.current = setTimeout(() => setActing(null), 2200);
  }

  function stopActing() {
    clearTimeout(clear.current);
    setActing(null);
  }

  const faceVariants: Variants = {
    enter: (squashed: boolean) =>
      reduced ? { opacity: 0 } : squashed ? { opacity: 0, scaleX: 1.1, scaleY: 0.88 } : { opacity: 0, scaleX: 0.97, scaleY: 0.97 },
    center: {
      opacity: 1,
      scaleX: 1,
      scaleY: 1,
      transition: reduced
        ? { duration: 0 }
        : { type: 'spring', stiffness: 460, damping: 26, mass: 0.6, opacity: { duration: 0.18, ease: EASE_OUT } },
    },
    exit: { opacity: 0, transition: { duration: reduced ? 0 : 0.14, ease: EASE_OUT } },
  };

  const rows = [moods.slice(0, 3), moods.slice(3)];

  return (
    <div className="crew-row">
      <motion.div
        className="crew-panel fin"
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.25 }}
        transition={{ duration: 0.62, ease: EASE_OUT }}
      >
        <div className="crew-preview" style={{ ['--shape' as string]: shapeColor[shape] }}>
          <span className="crew-try mono">{labels.try}</span>

          <div className="crew-face-box">
            <AnimatePresence initial={false} custom={squash.current}>
              <motion.img
                key={`${shape}-${previewMood}`}
                src={face(previewMood as FaceMood, shape)}
                alt=""
                width={280}
                height={280}
                className="crew-face"
                draggable={false}
                custom={squash.current}
                variants={faceVariants}
                initial="enter"
                animate="center"
                exit="exit"
              />
            </AnimatePresence>
            <AnimatePresence>
              {BadgeIcon && (
                <motion.span
                  key={acted?.badge}
                  className="crew-face-badge"
                  aria-hidden="true"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.4, rotate: -20 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.6, transition: { duration: 0.12 } }}
                  transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 22 }}
                >
                  <BadgeIcon size={22} strokeWidth={2} />
                </motion.span>
              )}
            </AnimatePresence>
          </div>

          <div className="crew-status-pill" aria-live="polite">
            <span className="crew-status-dot" style={{ background: moodColor[previewMood] }} />
            <span className="crew-status-text">
              {displayName} ·{' '}
              <AnimatePresence initial={false}>
                <motion.span
                  key={statusText}
                  className="crew-status-mood"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: reduced ? 0 : 0.16, ease: EASE_OUT }}
                >
                  {statusText}
                </motion.span>
              </AnimatePresence>
            </span>
          </div>
        </div>

        <div className="crew-controls">
          <div className="crew-group crew-group-shape">
            <span className="crew-group-label">{labels.shape}</span>
            <div className="crew-shapes" role="group" aria-label={labels.shape}>
              {shapes.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`crew-shape ${shape === item.id ? 'is-on' : ''}`}
                  aria-pressed={shape === item.id}
                  aria-label={item.label}
                  onClick={() => pickShape(item.id as Shape)}
                >
                  <img src={face('idle', item.id as Shape)} alt="" width={48} height={48} draggable={false} />
                </button>
              ))}
            </div>
          </div>

          <div className="crew-group crew-group-mood">
            <span className="crew-group-label">{labels.mood}</span>
            <div className="crew-mood-rows" role="group" aria-label={labels.mood}>
              {rows.map((row, index) => (
                <div className="crew-moods" key={index}>
                  {row.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`crew-mood ${moodId === item.id ? 'is-on' : ''}`}
                      aria-pressed={moodId === item.id}
                      onClick={() => pickMood(item.id as Mood)}
                    >
                      <span className="crew-mood-dot" style={{ background: moodColor[item.id as Mood] }} />
                      {item.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <div className="crew-group crew-group-name">
            <label className="crew-group-label" htmlFor="crew-name">
              {labels.name}
            </label>
            <div className="crew-name-field">
              <input
                id="crew-name"
                value={name}
                maxLength={18}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                placeholder={labels.name}
              />
            </div>
          </div>
        </div>
      </motion.div>

      <div className="crew-powers">
        {powers.map((power, index) => {
          const Icon = powerIcons[power.icon];
          return (
            <motion.button
              key={power.title}
              type="button"
              className={`crew-power ${acting === index ? 'is-acting' : ''}`}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.4 }}
              transition={{ duration: 0.5, ease: EASE_OUT, delay: index * 0.06 }}
              onPointerEnter={(event) => event.pointerType !== 'touch' && startActing(index)}
              onPointerLeave={stopActing}
              onFocus={(event) => event.currentTarget.matches(':focus-visible') && startActing(index)}
              onBlur={stopActing}
              onClick={() => startActing(index, true)}
              aria-label={`${power.title}. ${power.body}`}
            >
              <span className="crew-power-icon">
                <Icon size={18} strokeWidth={2} aria-hidden="true" />
              </span>
              <span className="crew-power-text">
                <span className="crew-power-title">{power.title}</span>
                <span className="crew-power-body">{power.body}</span>
              </span>
            </motion.button>
          );
        })}
      </div>
    </div>
  );
}
