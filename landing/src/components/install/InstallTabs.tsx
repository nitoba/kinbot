import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CommandBox } from './CommandBox';
import { kinbotFace } from '../../lib/crew';
import type { Dictionary, Locale } from '../../i18n/types';
import AppSim from '../sim/AppSim';
import '../../styles/install-faq-footer.css';

type TabId = 'linux' | 'macos' | 'windows';

interface Props {
  install: Dictionary['install'];
  common: Dictionary['common'];
  locale: Locale;
}

export function InstallTabs({ install, common, locale }: Props) {
  const [tab, setTab] = useState<TabId>('linux');
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  const tabsRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const slotRef = useRef<HTMLDivElement>(null);
  const stepTwoRef = useRef<HTMLElement>(null);
  const active = install.tabs.find((item) => item.id === tab) ?? install.tabs[0]!;
  const activeIndex = Math.max(0, install.tabs.findIndex((item) => item.id === tab));

  const labels = {
    copy: common.copy,
    copyLong: install.copyLong,
    copied: common.copied,
    failNote: install.copyFailNote,
  };

  useLayoutEffect(() => {
    const measure = () => {
      const node = tabRefs.current[activeIndex];
      if (node) setPill({ x: node.offsetLeft, w: node.offsetWidth });
    };
    measure();
    window.addEventListener('resize', measure);
    document.fonts?.ready.then(measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeIndex]);

  // Slide only after the pill has its first position, so it doesn't grow in on load.
  useEffect(() => {
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => setReady(true)));
    return () => cancelAnimationFrame(frame);
  }, []);

  // The step-2 slot is active while the install section is at least half visible.
  useEffect(() => {
    const section = document.getElementById('install');
    const slot = slotRef.current;
    if (!section || !slot) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const half = entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= window.innerHeight * 0.5;
        if (entry.isIntersecting && half) slot.setAttribute('data-active', 'true');
        else slot.removeAttribute('data-active');
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    io.observe(section);
    return () => io.disconnect();
  }, []);

  // Porcelana waves beside step 2, once.
  useEffect(() => {
    const node = stepTwoRef.current;
    if (!node) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        io.disconnect();
        node.classList.add('is-waving');
      },
      { threshold: 0.6 },
    );
    io.observe(node);
    return () => io.disconnect();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = install.tabs.length - 1;
    let next = activeIndex;
    if (event.key === 'ArrowRight') next = activeIndex === last ? 0 : activeIndex + 1;
    else if (event.key === 'ArrowLeft') next = activeIndex === 0 ? last : activeIndex - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else return;
    event.preventDefault();
    setTab(install.tabs[next]!.id);
    tabRefs.current[next]?.focus();
  }

  const windows = active.id === 'windows';
  const windowsBox = (
    <div className="ifx-windows">
      <p>{install.windowsBody}</p>
      <a href="https://github.com/nitoba/kinbot#install-details" target="_blank" rel="noreferrer">
        {install.windowsLink}
        <span aria-hidden="true">→</span>
      </a>
    </div>
  );

  return (
    <div className="ifx-install">
      <div className="ifx-head">
        <header className="ifx-header" data-reveal suppressHydrationWarning>
          <span className="ifx-eyebrow">{install.eyebrow}</span>
          <h2 className="ifx-title">{install.title}</h2>
        </header>

        <div data-reveal suppressHydrationWarning style={{ ['--i' as string]: 1 }}>
          <div
            className={`ifx-tabs${pill ? ' has-pill' : ''}${ready ? ' is-ready' : ''}`}
            role="tablist"
            aria-label={install.eyebrow}
            ref={tabsRef}
            onKeyDown={onKeyDown}
          >
            <span
              className="ifx-pill"
              aria-hidden="true"
              style={pill ? { transform: `translateX(${pill.x}px)`, width: pill.w } : undefined}
            />
            {install.tabs.map((item, index) => (
              <button
                key={item.id}
                ref={(node) => {
                  tabRefs.current[index] = node;
                }}
                type="button"
                role="tab"
                id={`install-tab-${item.id}`}
                aria-selected={active.id === item.id}
                aria-controls="install-panel install-panel-d"
                tabIndex={active.id === item.id ? 0 : -1}
                className={`ifx-tab${active.id === item.id ? ' is-on' : ''}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.badge && <span className={`ifx-badge ifx-badge-${item.id}`}>{item.badge}</span>}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="ifx-phone" role="tabpanel" id="install-panel" aria-labelledby={`install-tab-${active.id}`}>
        {windows ? (
          windowsBox
        ) : (
          <>
            <CommandBox command={common.installCommand} labels={labels} variant="stack" phone typeOnView />
          </>
        )}
        <ol className="ifx-quick">
          {install.quick.map((line, index) => (
            <li key={line}>
              <span className="ifx-num" aria-hidden="true">
                {index + 1}
              </span>
              {line}
            </li>
          ))}
        </ol>
      </div>

      <div className="ifx-steps">
        <article className="ifx-card fin" data-reveal suppressHydrationWarning>
          <div className="ifx-step-head">
            <span className="ifx-num mono" aria-hidden="true">
              1
            </span>
            <h3 className="ifx-step-title">{install.steps[0]?.title}</h3>
          </div>
          <p className="ifx-step-body">{install.steps[0]?.body}</p>
          <div className="ifx-cmd-slot" role="tabpanel" id="install-panel-d" aria-labelledby={`install-tab-${active.id}`}>
            {windows ? (
              windowsBox
            ) : (
              <CommandBox command={common.installCommand} labels={labels} variant="stack" typeOnView />
            )}
          </div>
        </article>

        <article className="ifx-card ifx-card-two fin" data-reveal suppressHydrationWarning style={{ ['--i' as string]: 1 }} ref={stepTwoRef}>
          <div className="ifx-step-head">
            <span className="ifx-num mono" aria-hidden="true">
              2
            </span>
            <h3 className="ifx-step-title">{install.steps[1]?.title}</h3>
            <img className="ifx-wave" src={kinbotFace('happy')} alt="" width={32} height={32} loading="lazy" />
          </div>
          <p className="ifx-step-body">{install.steps[1]?.body}</p>
          <div className="ifx-shot sim-slot" data-sim-slot="connect" ref={slotRef} suppressHydrationWarning>
            <img src="/assets/shots/B2gDY.png" alt={install.setupAlt} width="1920" height="1200" loading="lazy" />
            <AppSim scene="connect" locale={locale} />
          </div>
        </article>

        <article className="ifx-card fin" data-reveal suppressHydrationWarning style={{ ['--i' as string]: 2, ['--fin-c' as string]: 'var(--blue)' }}>
          <div className="ifx-step-head">
            <span className="ifx-num mono" aria-hidden="true">
              3
            </span>
            <h3 className="ifx-step-title">{install.steps[2]?.title}</h3>
          </div>
          <p className="ifx-step-body">{install.steps[2]?.body}</p>
          <div className="ifx-firstbot">
            <img src="/assets/banner/blue-curious.png" alt="" width={150} height={150} loading="lazy" />
            <p className="ifx-bubble">
              <strong>{install.firstBot.name}</strong>
              <span>· {install.firstBot.says}</span>
            </p>
          </div>
        </article>
      </div>

      <p className="ifx-note" data-reveal suppressHydrationWarning style={{ ['--i' as string]: 3 }}>
        {install.note}
      </p>
    </div>
  );
}
