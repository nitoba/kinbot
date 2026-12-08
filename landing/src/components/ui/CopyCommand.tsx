import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Keyboard } from 'lucide-react';

interface Props {
  command: string;
  copy: string;
  copied: string;
  /** Short fallback if `hint` is not given. */
  failed: string;
  /** Full sentence for the failed state, with `{key}` where the shortcut goes. */
  hint?: string | undefined;
  className?: string;
  compact?: boolean;
}

type State = 'idle' | 'copied' | 'failed';

/**
 * The install command with its Copy button (Pencil: Install Command, State sheet "Copy").
 * The button keeps a fixed width so the label can change without moving anything.
 */
export function CopyCommand({ command, copy, copied, failed, hint, className = '', compact = false }: Props) {
  const [state, setState] = useState<State>('idle');
  const codeRef = useRef<HTMLSpanElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    if (timer.current) window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(command);
      setState('copied');
      timer.current = window.setTimeout(() => setState('idle'), 1600);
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
    }
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const key = isMac ? '⌘C' : 'Ctrl+C';
  const label = state === 'copied' ? copied : state === 'failed' ? key : copy;
  const Icon = state === 'copied' ? Check : state === 'failed' ? Keyboard : Copy;
  const iconSize = compact ? 14 : 16;

  return (
    <div className={`hero-copy ${compact ? 'is-compact' : ''} ${className}`}>
      <div className="hero-copy-box">
        <span aria-hidden="true" className="hero-copy-prompt">
          $
        </span>
        <span ref={codeRef} className="hero-copy-code" data-selected={state === 'failed' ? '' : undefined}>
          {command}
        </span>
        <button type="button" onClick={handleCopy} className="hero-copy-btn" data-state={state} aria-live="polite">
          <Icon size={iconSize} strokeWidth={state === 'copied' ? 2.25 : 2} aria-hidden="true" />
          <span>{label}</span>
        </button>
      </div>
      {state === 'failed' && (
        <p className="hero-copy-hint" role="status">
          {hint ? hint.replace('{key}', key) : failed}
        </p>
      )}
    </div>
  );
}
