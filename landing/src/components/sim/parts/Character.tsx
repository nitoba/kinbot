import type { CSSProperties } from 'react';
import { Check, Ellipsis, Hand, Moon, X } from 'lucide-react';
import { shapeTint } from '../bots';
import type { BadgeKind, Mood, Shape, Status } from '../types';

const moodOf: Record<Status, Mood> = {
  working: 'working',
  thinking: 'thinking',
  waiting: 'waiting',
  done: 'done',
  stuck: 'stuck',
  ready: 'idle',
  asleep: 'sleeping',
};

const badgeOf: Record<Status, BadgeKind | null> = {
  working: 'working',
  thinking: 'working',
  waiting: 'waiting',
  done: 'done',
  stuck: 'stuck',
  ready: null,
  asleep: 'sleeping',
};

const glyph: Record<BadgeKind, typeof Check> = {
  working: Ellipsis,
  waiting: Hand,
  done: Check,
  stuck: X,
  sleeping: Moon,
};

interface CharacterProps {
  shape: Shape;
  size: number;
  /** A bot's status picks its eyes and its corner badge. */
  status?: Status;
  /** Override: show the eyes without the badge (used for stacked faces). */
  badge?: boolean;
  glow?: boolean;
  /** Rings that breathe out while the bot works (the Bot map nodes). */
  pulse?: boolean;
  /** One hop, e.g. the crew reacting to a connection. */
  hop?: boolean;
  /** Stagger the blink so a row of faces never blinks in sync. */
  seed?: number;
  className?: string;
}

/** A bot's face drawn in CSS, so it stays crisp at any size and its eyes can change with its status. */
export function Character({
  shape,
  size,
  status = 'ready',
  badge = true,
  glow = false,
  pulse = false,
  hop = false,
  seed = 0,
  className,
}: CharacterProps) {
  const tint = shapeTint[shape];
  const mood = moodOf[status];
  const kind = badgeOf[status];
  const style = {
    '--s': `${size}px`,
    '--c': tint.base,
    '--c2': tint.lit,
    '--blink': `${-((seed * 1.37) % 5).toFixed(2)}s`,
  } as CSSProperties;
  const Glyph = kind ? glyph[kind] : null;
  const showBadge = badge && size >= 16;
  return (
    <span
      className={`sim-char${className ? ` ${className}` : ''}`}
      data-shape={shape}
      data-mood={mood}
      data-tiny={size <= 24 ? 'true' : undefined}
      data-glow={glow ? 'true' : undefined}
      data-pulse={pulse ? 'true' : undefined}
      data-hop={hop ? 'true' : undefined}
      style={style}
      aria-hidden="true"
    >
      <span className="sim-char__body" />
      <span className="sim-char__eye" />
      <span className="sim-char__eye" data-r="true" />
      {mood === 'done' && size >= 40 ? <span className="sim-char__mouth" /> : null}
      {mood !== 'done' && mood !== 'sleeping' && mood !== 'stuck' && size >= 44 && shape === 'sphere' ? <span className="sim-char__dot" /> : null}
      {showBadge && Glyph && kind ? (
        <span className="sim-char__badge" data-b={kind} key={kind}>
          <Glyph strokeWidth={2.6} />
        </span>
      ) : null}
    </span>
  );
}

/** A small overlapping stack of faces (rooms, stat cards, discussion links). */
export function FaceStack({ shapes, size, overlap }: { shapes: Shape[]; size: number; overlap: number }) {
  return (
    <span className="sim-faces" style={{ ['--ov' as string]: `${-overlap}px` } as CSSProperties}>
      {shapes.map((shape, i) => (
        <Character key={`${shape}-${i}`} shape={shape} size={size} badge={false} seed={i + 2} />
      ))}
    </span>
  );
}
