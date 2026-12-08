import type { CSSProperties } from 'react';
import type { Shape, Status } from '../types';
import { Live } from './Bits';

const ink: Record<Shape, string> = {
  sphere: 'var(--s-green-t)',
  squircle: 'var(--s-blue-t)',
  hex: 'var(--s-orange-t)',
  tablet: 'var(--s-violet-t)',
  drop: 'var(--s-pink-t)',
};

/** A bot's one-line status in the app's colours: shimmer while working, amber while waiting, soft when idle. */
export function StatusLine({ status, shape, children, className }: { status: Status; shape: Shape; children: string; className?: string | undefined }) {
  if (status === 'working' || status === 'thinking') {
    return (
      <Live color={ink[shape]} className={className}>
        {children}
      </Live>
    );
  }
  const color: Record<Status, string> = {
    working: '',
    thinking: '',
    waiting: 'var(--s-amber-t)',
    done: 'var(--s-green-t)',
    stuck: 'var(--s-red-t)',
    ready: 'var(--s-so)',
    asleep: 'var(--s-so)',
  };
  return (
    <span className={className} style={{ color: color[status] } as CSSProperties}>
      {children}
    </span>
  );
}

export { ink as shapeInk };
