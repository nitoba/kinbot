import { useState } from 'react';
import { face, type Shape } from '../../lib/crew';

const peeks: Shape[] = ['squircle', 'hex', 'drop', 'sphere', 'tablet', 'squircle'];

interface Props {
  items: { q: string; a: string }[];
}

export function FAQList({ items }: Props) {
  const [open, setOpen] = useState(0);

  return (
    <div className="ifx-list">
      {items.map((item, index) => {
        const isOpen = open === index;
        const panelId = `faq-panel-${index}`;
        const buttonId = `faq-button-${index}`;

        return (
          <div className="ifx-row" key={item.q} data-reveal suppressHydrationWarning style={{ ['--i' as string]: index }}>
            <div className={`ifx-item${isOpen ? ' is-open' : ''}`}>
              <h3 className="ifx-q-wrap">
                <button
                  id={buttonId}
                  type="button"
                  className="ifx-q"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpen(isOpen ? -1 : index)}
                >
                  <span className="ifx-q-text">{item.q}</span>
                  <img
                    className="ifx-peek"
                    src={face('curious', peeks[index] ?? 'squircle')}
                    alt=""
                    width={44}
                    height={44}
                    loading="lazy"
                    aria-hidden="true"
                  />
                  <svg className="ifx-toggle" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    <path className="ifx-toggle-v" d="M12 5v14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </h3>

              <div className="ifx-panel" id={panelId} role="region" aria-labelledby={buttonId}>
                <div className="ifx-panel-in">
                  <p className="ifx-a">{item.a}</p>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
