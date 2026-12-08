import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { reveal } from '../model/common';
import type { Msg } from '../types';

/** A number badge that pops when its value changes (never on first paint). */
export function Count({ n, tone, hide }: { n: number; tone?: 'amber' | undefined; hide?: boolean | undefined }) {
  const prev = useRef(n);
  const bump = prev.current !== n;
  useEffect(() => {
    prev.current = n;
  });
  if (hide) return null;
  return (
    <span key={n} className="sim-count" data-tone={tone} data-bump={bump ? 'true' : undefined}>
      {n}
    </span>
  );
}

/** A value that rises in when it changes (stat cards, the big numbers). */
export function Swap({ k, className, children }: { k: string | number; className?: string; children: ReactNode }) {
  const prev = useRef(k);
  const changed = prev.current !== k;
  useEffect(() => {
    prev.current = k;
  });
  return (
    <span key={k} className={className} style={changed ? { animation: 'sim-rise 260ms var(--ease) both', display: 'inline-block' } : undefined}>
      {children}
    </span>
  );
}

/** Live text: the shimmer the app uses for work that is happening right now. */
export function Live({ children, color, className, on = true }: { children: ReactNode; color?: string | undefined; className?: string | undefined; on?: boolean }) {
  if (!on) return <span className={className}>{children}</span>;
  return (
    <span className={`sim-shimmer${className ? ` ${className}` : ''}`} style={color ? ({ '--shim': color } as CSSProperties) : undefined}>
      {children}
    </span>
  );
}

export function TypingDots() {
  return (
    <span className="sim-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/** A message body that streams word by word between t0 and the end, with the dots before. */
export function Streamed({ msg, now, className, render }: { msg: Msg; now: number; className?: string; render?: (text: string) => ReactNode }) {
  const r = reveal(msg, now);
  if (r.typing) return <TypingDots />;
  return <span className={className}>{render ? render(r.text) : r.text}</span>;
}

/** Keep a scroll area pinned to its bottom while content grows, unless the person scrolled up to read. */
export function useStick(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  return ref;
}
