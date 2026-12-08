import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Link, Terminal } from 'lucide-react';
import { CopyCommand } from './CopyCommand';

interface Props {
  command: string;
  box: string;
  copyLink: string;
  show: string;
  hide: string;
  copied: string;
  copy: string;
  copiedLabel: string;
  failed: string;
  hint?: string | undefined;
}

/** Phone hero CTA (Pencil: Phone CTA > Send To Computer). The command cannot run on a phone, so the link is the action. */
export function HeroMobileCta({ command, box, copyLink, show, hide, copied, copy, copiedLabel, failed, hint }: Props) {
  const [state, setState] = useState<'idle' | 'copied'>('idle');
  const [open, setOpen] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copyLinkNow() {
    if (timer.current) window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setState('copied');
      timer.current = window.setTimeout(() => setState('idle'), 2200);
    } catch {
      setOpen(true);
    }
  }

  return (
    <div className="hero-send">
      <p className="hero-send-text">{box}</p>
      <button type="button" className="hero-send-btn" data-state={state} onClick={copyLinkNow} aria-live="polite">
        {state === 'copied' ? <Check size={16} strokeWidth={2.25} aria-hidden="true" /> : <Link size={16} strokeWidth={2} aria-hidden="true" />}
        <span>{state === 'copied' ? copied : copyLink}</span>
      </button>
      <button type="button" className="hero-send-show" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <Terminal size={14} strokeWidth={2} aria-hidden="true" />
        <span>{open ? hide : show}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="command"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1, transition: { duration: 0.24, ease: [0.2, 0.8, 0.2, 1] } }}
            exit={{ height: 0, opacity: 0, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } }}
            className="overflow-hidden"
          >
            <CopyCommand command={command} copy={copy} copied={copiedLabel} failed={failed} hint={hint} compact />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
