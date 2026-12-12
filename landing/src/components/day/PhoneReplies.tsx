import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export function PhoneReplies({ replies, sent }: { replies: string[]; sent: string }) {
  const [choice, setChoice] = useState<string | null>(null);
  const reduced = useReducedMotion();

  return (
    <div className="dy-replies">
      <AnimatePresence mode="wait" initial={false}>
        {choice ? (
          <motion.div
            key="sent"
            initial={reduced ? false : { opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: 'spring', stiffness: 320, damping: 20 }}
            className="dy-sent"
            role="status"
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className="dy-sent-check">
              <path d="M3 8.5l3 3 7-7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>
              {choice} · {sent}
            </span>
          </motion.div>
        ) : (
          <motion.div key="buttons" className="dy-reply-row" {...(reduced ? {} : { exit: { opacity: 0, y: -4 } })}>
            {replies.map((reply) => (
              <button key={reply} type="button" className="dy-reply" onClick={() => setChoice(reply)}>
                {reply}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
