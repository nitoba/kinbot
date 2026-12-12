import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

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
