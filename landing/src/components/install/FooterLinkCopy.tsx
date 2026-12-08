import { useEffect, useRef, useState } from 'react';

interface Props {
  label: string;
  copied: string;
  failed: string;
}

/** Phone footer button: the install command can't run on a phone, so it copies the page link. */
export function FooterLinkCopy({ label, copied, failed }: Props) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copyLink() {
    if (timer.current) window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setState('copied');
      timer.current = window.setTimeout(() => setState('idle'), 2200);
    } catch {
      setState('failed');
      timer.current = window.setTimeout(() => setState('idle'), 3200);
    }
  }

  return (
    <button type="button" className={`ifx-linkbtn is-${state}`} onClick={copyLink} aria-live="polite">
      <span className="cmd-btn-in" key={state}>
        {state === 'copied' ? (
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="cmd-icon">
            <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="cmd-icon">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {state === 'copied' ? copied : state === 'failed' ? failed : label}
      </span>
    </button>
  );
}
