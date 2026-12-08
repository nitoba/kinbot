import { useEffect, useRef, useState, type ReactNode } from 'react';

type State = 'idle' | 'copied' | 'failed';

export interface CommandLabels {
  copy: string;
  /** Long idle label, shown instead of `copy` on the phone layout. */
  copyLong?: string;
  copied: string;
  /** Sentence shown under the box when the clipboard is blocked. */
  failNote: string;
}

interface Props {
  command: string;
  labels: CommandLabels;
  /** `stack`: text on top, button below (install card). `bar`: one line with the button on the right. */
  variant: 'stack' | 'bar';
  /** Phone layout of the stack variant: the button spans the box. */
  phone?: boolean;
  /** Type the command once, the first time it scrolls into view. */
  typeOnView?: boolean;
}

const COPIED_MS = 1600;

/**
 * Display-only break opportunities: after path slashes (not inside "//"), while the pipe with its target
 * ("| sh") and the flags ("-fsSL") never split. The text itself is untouched; copying uses the raw command.
 */
function breakable(text: string) {
  const parts: ReactNode[] = [];
  text.split(/(\| \S*|-\w+)/).forEach((chunk, index) => {
    if (index % 2 === 1) {
      parts.push(
        <span key={`k${index}`} className="cmd-keep">
          {chunk}
        </span>,
      );
      return;
    }
    let last = 0;
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] === '/' && chunk[i + 1] !== '/' && i + 1 < chunk.length) {
        parts.push(chunk.slice(last, i + 1), <wbr key={`w${index}-${i}`} />);
        last = i + 1;
      }
    }
    parts.push(chunk.slice(last));
  });
  return parts;
}
const FAILED_MS = 3600;

export function CommandBox({ command, labels, variant, phone = false, typeOnView = false }: Props) {
  const [state, setState] = useState<State>('idle');
  const [shown, setShown] = useState(command.length);
  const [typing, setTyping] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    if (!typeOnView) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = boxRef.current;
    if (!box) return;

    setShown(0);
    let raf = 0;
    const perChar = Math.min(30, 1200 / command.length);
    const run = () => {
      setTyping(true);
      const start = performance.now();
      const tick = (now: number) => {
        const count = Math.min(command.length, Math.floor((now - start) / perChar));
        setShown(count);
        if (count < command.length) raf = requestAnimationFrame(tick);
        else setTyping(false);
      };
      raf = requestAnimationFrame(tick);
    };

    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        io.disconnect();
        run();
      },
      { threshold: 0.6 },
    );
    io.observe(box);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [command, typeOnView]);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    if (timer.current) window.clearTimeout(timer.current);
    setShown(command.length);
    setTyping(false);
    try {
      await navigator.clipboard.writeText(command);
      setState('copied');
      timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
    } catch {
      setState('failed');
      const node = codeRef.current;
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      timer.current = window.setTimeout(() => setState('idle'), FAILED_MS);
    }
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const keys = isMac ? '⌘C' : 'Ctrl+C';
  const typed = command.slice(0, shown);
  const rest = command.slice(shown);

  return (
    <div className={`cmd cmd-${variant}${phone ? ' is-phone' : ''}`} ref={boxRef}>
      <div className="cmd-box">
        <p className="cmd-line">
          <span className="cmd-prompt" aria-hidden="true">
            $
          </span>
          <code className="cmd-code" ref={codeRef} aria-label={command}>
            <span aria-hidden="true">{breakable(typed)}</span>
            {typing && <span className="cmd-caret" aria-hidden="true" />}
            <span className="cmd-rest" aria-hidden="true">
              {breakable(rest)}
            </span>
          </code>
        </p>
        <button
          type="button"
          className={`cmd-btn is-${state}`}
          onClick={handleCopy}
          aria-live="polite"
        >
          <span className="cmd-btn-in" key={state}>
            {state === 'copied' ? (
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="cmd-icon">
                <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : state === 'failed' ? (
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="cmd-icon">
                <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="1.75" stroke="currentColor" strokeWidth="1.3" />
                <path d="M4.5 7h.01M7 7h.01M9.5 7h.01M11.5 7h.01M5 9.5h6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="cmd-icon">
                <rect x="8" y="8" width="14" height="14" rx="2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            {state === 'copied' ? (
              labels.copied
            ) : state === 'failed' ? (
              keys
            ) : (
              <>
                <span className="cmd-label-short">{labels.copy}</span>
                <span className="cmd-label-long">{labels.copyLong ?? labels.copy}</span>
              </>
            )}
          </span>
        </button>
      </div>
      {state === 'failed' && (
        <p className="cmd-note" role="status">
          {labels.failNote}
        </p>
      )}
    </div>
  );
}
