import { useMemo, useState, type CSSProperties } from 'react';
import {
  Activity,
  ArrowUp,
  AtSign,
  CalendarClock,
  ChevronDown,
  CircleCheck,
  CircleX,
  Clock3,
  Hand,
  Hash,
  House,
  LayoutDashboard,
  LoaderCircle,
  MessagesSquare,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Plus,
  Settings,
} from 'lucide-react';
import { appBots } from '../bots';
import { makeT } from '../copy';
import { useEngine } from '../engine';
import {
  botOrder,
  homeModel,
  pendingNeeds,
  workingBots,
  type HomeState,
  type Routine,
  type RoutineState,
  type Tone,
  type View,
} from '../model/home';
import { Character, FaceStack } from '../parts/Character';
import { Count, Live, Swap } from '../parts/Bits';
import { StatusLine, shapeInk } from '../parts/StatusLine';
import { HOME_DURATION, homeScript } from '../script';
import type { Locale } from '../types';
import { ChatView, NeedsView, RoutinesView } from './HomeViews';

interface Props {
  locale: Locale;
  playing: boolean;
  reduced: boolean;
  frozenAt: number | null;
  onEngage?: () => void;
}

const glyphOf: Record<RoutineState, { Icon: typeof CircleCheck; color: string; spin?: boolean }> = {
  done: { Icon: CircleCheck, color: 'var(--s-green-t)' },
  failed: { Icon: CircleX, color: 'var(--s-red-t)' },
  next: { Icon: Clock3, color: 'var(--s-green-t)' },
  later: { Icon: Clock3, color: 'var(--s-so)' },
  running: { Icon: LoaderCircle, color: 'var(--s-green-t)', spin: true },
};

export function HomeScene({ locale, playing, reduced, frozenAt }: Props) {
  const t = useMemo(() => makeT(locale), [locale]);
  const script = useMemo(() => homeScript(t), [t]);
  const { state: s, send, engage, fading } = useEngine({
    scene: 'home',
    model: homeModel,
    script,
    duration: HOME_DURATION,
    hold: 6500,
    t,
    playing,
    reduced,
    frozenAt,
  });

  // Lives outside the engine on purpose: the loop restart resets the script's state, never the person's layout.
  const [collapsed, setCollapsed] = useState(false);
  const pending = pendingNeeds(s);
  const go = (view: View, bot?: string) => send({ t: 'view', view, bot });
  const resolve = (id: string, how: 'approved' | 'declined' | 'answered', opt?: string) => send({ t: 'resolve', id, how, opt });

  return (
    <div className="sim-scene sim-home" data-collapsed={collapsed ? 'true' : undefined} data-fading={fading ? 'true' : undefined} onPointerMove={engage}>
      <Sidebar s={s} t={t} go={go} pendingCount={pending.length} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
      <main className="sim-page">
        {s.view === 'home' && <HomeView s={s} t={t} go={go} send={send} resolve={resolve} />}
        {s.view === 'needs' && <NeedsView s={s} t={t} resolve={resolve} go={go} />}
        {s.view === 'routines' && <RoutinesView s={s} t={t} send={send} />}
        {s.view === 'chat' && <ChatView s={s} t={t} send={send} resolve={resolve} go={go} />}
      </main>
    </div>
  );
}

/* ---------------------------------- sidebar ---------------------------------- */

type GoFn = (view: View, bot?: string) => void;

function Sidebar({ s, t, go, pendingCount, collapsed, onToggle }: { s: HomeState; t: ReturnType<typeof makeT>; go: GoFn; pendingCount: number; collapsed: boolean; onToggle: () => void }) {
  const nav: Array<{ id: string; Icon: typeof House; label: string; count?: number; amber?: boolean; view?: View }> = [
    { id: 'home', Icon: House, label: t('nav.home'), view: 'home' },
    { id: 'needs', Icon: Hand, label: t('nav.needs'), count: pendingCount, amber: true, view: 'needs' },
    { id: 'chats', Icon: MessagesSquare, label: t('nav.chats'), count: 48 },
    { id: 'routines', Icon: CalendarClock, label: t('nav.routines'), count: 6, view: 'routines' },
    { id: 'work', Icon: LayoutDashboard, label: t('nav.work'), count: 3 },
    { id: 'map', Icon: Network, label: t('nav.map') },
  ];
  return (
    <nav className="sim-side" aria-label="Kinbot">
      <div className="sim-side__brand">
        <img className="sim-mark sim-mark--dark" src="/assets/logo/mark-dark-ok.svg" width={40} height={40} alt="" draggable={false} />
        <img className="sim-mark sim-mark--light" src="/assets/logo/mark-light-ok.svg" width={40} height={40} alt="" draggable={false} />
        <span className="sim-head sim-side__name">Kinbot</span>
        <button
          type="button"
          className="sim-iconbtn sim-side__toggle"
          aria-label={collapsed ? t('nav.expand') : t('nav.collapse')}
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          {collapsed ? <PanelLeftOpen size={16} strokeWidth={1.8} key="open" /> : <PanelLeftClose size={16} strokeWidth={1.8} key="close" />}
        </button>
      </div>

      {nav.map(({ id, Icon, label, count, amber, view }) => {
        const active = view === s.view && s.view !== 'chat';
        return (
          <div className="sim-nav" key={id}>
            <button
              type="button"
              className="sim-nav__row"
              data-active={active ? 'true' : undefined}
              aria-current={active ? 'page' : undefined}
              onClick={view ? () => go(view) : undefined}
            >
              <span className="sim-nav__icon" data-amber={amber && (count ?? 0) > 0 ? 'true' : undefined}>
                <Icon size={20} strokeWidth={1.7} />
              </span>
              <span className="sim-nav__label">{label}</span>
              <span style={{ flex: 1 }} />
              {count !== undefined ? <Count n={count} tone={amber && count > 0 ? 'amber' : undefined} hide={amber && count === 0} /> : null}
            </button>
          </div>
        );
      })}

      <div className="sim-sec">
        <span>{t('nav.bots')}</span>
        <button type="button" className="sim-iconbtn sim-iconbtn--sm" aria-label={t('nav.newBot')}>
          <Plus size={14} strokeWidth={1.8} />
        </button>
      </div>

      {botOrder.map((id) => {
        const def = appBots[id]!;
        const b = s.bots[id]!;
        const active = s.view === 'chat' && s.chatBot === id;
        const need = pendingNeeds(s).filter((n) => n.bot === id).length;
        return (
          <div className="sim-bot" key={id}>
            <button
              type="button"
              className="sim-bot__row"
              data-active={active ? 'true' : undefined}
              aria-current={active ? 'page' : undefined}
              aria-label={t('home.openChat', { name: def.name })}
              onClick={() => go('chat', id)}
            >
              <Character shape={def.shape} size={36} status={b.status} seed={botOrder.indexOf(id)} />
              <span className="sim-bot__text">
                <span className="sim-head sim-bot__name">{def.name}</span>
                <StatusLine status={b.status} shape={def.shape} className="sim-bot__status">
                  {b.line}
                </StatusLine>
              </span>
              {b.status === 'waiting' && need > 0 ? (
                <span className="sim-need-dot" key={need}>
                  {need}
                </span>
              ) : b.unread > 0 ? (
                <Count n={b.unread} />
              ) : null}
            </button>
          </div>
        );
      })}

      <div className="sim-bot">
        <button type="button" className="sim-bot__row sim-bot__row--add">
          <span className="sim-add">
            <Plus size={16} strokeWidth={1.8} />
          </span>
          <span className="sim-nav__label">{t('nav.newBot')}</span>
        </button>
      </div>

      <div className="sim-sec">
        <span>{t('nav.rooms')}</span>
        <button type="button" className="sim-iconbtn sim-iconbtn--sm" aria-label={t('nav.add')}>
          <Plus size={14} strokeWidth={1.8} />
        </button>
      </div>

      {[
        { id: 'infra', shapes: ['sphere', 'squircle'] as const, dot: true, strong: true },
        { id: 'home', shapes: ['sphere', 'hex', 'drop'] as const },
        { id: 'study', shapes: ['tablet'] as const },
      ].map((r) => (
        <div className="sim-room" key={r.id}>
          <button type="button" className="sim-room__row">
            <span className="sim-room__hash">
              <Hash size={16} strokeWidth={1.8} />
            </span>
            <span className="sim-nav__label" style={r.strong ? { fontWeight: 600, color: 'var(--s-fg)' } : undefined}>
              {r.id}
            </span>
            <span style={{ flex: 1 }} />
            <FaceStack shapes={[...r.shapes]} size={16} overlap={5} />
            {r.dot ? <span className="sim-room__dot" /> : null}
          </button>
        </div>
      ))}

      <div style={{ flex: 1 }} />
      <div className="sim-user">
        <div className="sim-user__row">
          <span className="sim-me">N</span>
          <span className="sim-user__text">
            <span className="sim-user__name">Nitoba</span>
            <span className="sim-user__status">
              <i />
              {t('nav.connected')}
            </span>
          </span>
          <button type="button" className="sim-iconbtn" aria-label={t('nav.settings')}>
            <Settings size={16} strokeWidth={1.8} />
          </button>
        </div>
      </div>
    </nav>
  );
}

/* ------------------------------------ home ------------------------------------ */

interface HomeViewProps {
  s: HomeState;
  t: ReturnType<typeof makeT>;
  go: GoFn;
  send: ReturnType<typeof useEngine<HomeState, import('../model/home').HomeEv>>['send'];
  resolve: (id: string, how: 'approved' | 'declined' | 'answered', opt?: string) => void;
}

function subtitle(t: HomeViewProps['t'], w: number, n: number): string {
  if (n === 0 && w === 0) return t('home.sub.calm');
  if (n === 0) return w === 1 ? t('home.sub.n0w1') : t('home.sub.n0', { w });
  if (w === 0) return n === 1 ? t('home.sub.w0n1') : t('home.sub.w0', { n });
  if (w === 1 && n === 1) return t('home.sub.b1');
  if (w === 1) return t('home.sub.w1', { n });
  if (n === 1) return t('home.sub.n1', { w });
  return t('home.sub.a', { w, n });
}

function HomeView({ s, t, go, send, resolve }: HomeViewProps) {
  const pending = pendingNeeds(s);
  const working = workingBots(s);
  const needBots = [...new Set(pending.map((n) => n.bot))].sort((a, b) => botOrder.indexOf(a as never) - botOrder.indexOf(b as never));
  const picked = appBots[s.composerBot]!;
  const submit = () => send({ t: 'send', text: s.draft });
  const statLabel = s.stat.label === 'minutes' ? t('home.stat.minutes') : s.stat.label === 'running' ? t('home.stat.running') : t('home.stat.next');

  return (
    <div className="sim-home__body">
      <div className="sim-home__inner">
        <div className="sim-greet">
          <div className="sim-greet__crew" aria-hidden="true">
            <Character shape="squircle" size={40} status={s.bots.dev!.status} seed={1} />
            <Character shape="sphere" size={60} status={s.bots.atlas!.status} glow seed={0} />
            <Character shape="hex" size={40} status={s.bots.financas!.status} seed={2} />
          </div>
          <div className="sim-greet__text">
            <h2 className="sim-head sim-greet__h">{t('home.greeting')}</h2>
            <p className="sim-greet__p">
              <Swap k={`${working.length}-${pending.length}`}>{subtitle(t, working.length, pending.length)}</Swap>
            </p>
          </div>
        </div>

        <form
          className="sim-ask"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            value={s.draft}
            onChange={(e) => send({ t: 'draft', text: e.target.value })}
            placeholder={t('home.ask')}
            aria-label={t('home.askAria')}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="send"
          />
          <div className="sim-ask__row">
            <button type="button" className="sim-picker" aria-label={t('home.pickBot', { name: picked.name })} onClick={() => send({ t: 'pick' })}>
              <Character shape={picked.shape} size={22} badge={false} seed={3} />
              <span className="sim-head sim-ink" data-shape={picked.shape}>
                {picked.name}
              </span>
              <ChevronDown size={13} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="sim-iconbtn sim-iconbtn--lg"
              aria-label={t('home.mention')}
              onClick={() => send({ t: 'draft', text: `${s.draft}${s.draft && !s.draft.endsWith(' ') ? ' ' : ''}@${picked.name} ` })}
            >
              <AtSign size={16} strokeWidth={1.8} />
            </button>
            <button type="button" className="sim-iconbtn sim-iconbtn--lg" aria-label={t('home.attach')}>
              <Paperclip size={16} strokeWidth={1.8} />
            </button>
            <span style={{ flex: 1 }} />
            <button type="submit" className="sim-send" data-ready={s.draft.trim() ? 'true' : undefined} aria-label={t('home.send')}>
              <ArrowUp size={17} strokeWidth={2} />
            </button>
          </div>
        </form>

        <div className="sim-stats">
          <button type="button" className="sim-stat" data-amber="true" onClick={() => go('needs')}>
            <span className="sim-stat__h">
              <span className="sim-stat__i">
                <Hand size={15} strokeWidth={1.8} />
              </span>
              <FaceStack shapes={needBots.slice(0, 2).map((id) => appBots[id]!.shape)} size={18} overlap={5} />
            </span>
            <Swap k={pending.length} className="sim-head sim-stat__v">{pending.length}</Swap>
            <span className="sim-stat__l">{t('home.stat.need')}</span>
          </button>
          <button type="button" className="sim-stat">
            <span className="sim-stat__h">
              <span className="sim-stat__i">
                <Activity size={15} strokeWidth={1.8} />
              </span>
              <FaceStack shapes={working.slice(0, 2).map((id) => appBots[id]!.shape)} size={18} overlap={5} />
            </span>
            <Swap k={working.length} className="sim-head sim-stat__v">{working.length}</Swap>
            <Live color="var(--s-mu)" on={working.length > 0} className="sim-stat__l">
              {t('home.stat.working')}
            </Live>
          </button>
          <button type="button" className="sim-stat" onClick={() => go('routines')}>
            <span className="sim-stat__h">
              <span className="sim-stat__i">
                <CalendarClock size={15} strokeWidth={1.8} />
              </span>
            </span>
            <Swap k={s.stat.minutes} className="sim-head sim-stat__v">{s.stat.minutes}</Swap>
            <Swap k={s.stat.label} className="sim-stat__l">{statLabel}</Swap>
          </button>
          <button type="button" className="sim-stat">
            <span className="sim-stat__h">
              <span className="sim-stat__i">
                <MessagesSquare size={15} strokeWidth={1.8} />
              </span>
            </span>
            <span className="sim-head sim-stat__v">{s.chatsOpen}</span>
            <span className="sim-stat__l">{t('home.stat.chats')}</span>
          </button>
        </div>

        <div className="sim-cols">
          <section className="sim-card sim-cont" aria-label={t('home.continue')}>
            <header className="sim-card__h">
              <h3>{t('home.continue')}</h3>
              <button type="button" className="sim-link">
                {t('home.seeAll')}
              </button>
            </header>
            {s.rows.map((r) => {
              const def = appBots[r.bot]!;
              const b = s.bots[r.bot]!;
              const need = r.need ? s.needs.find((n) => n.id === r.need) : undefined;
              const inline = r.inline && need?.state === 'pending';
              const rowStatus = need?.state === 'pending' ? 'waiting' : r.tone === 'live' ? 'working' : b.status === 'waiting' ? 'ready' : b.status;
              return (
                <div className="sim-crow" key={r.id} data-fresh={r.fresh ? 'true' : undefined}>
                  <button type="button" className="sim-crow__main" onClick={() => go('chat', r.bot)} aria-label={`${r.title}. ${def.name} ${r.sub}`}>
                    <Character shape={def.shape} size={30} status={rowStatus === 'ready' || r.tone === 'muted' ? 'ready' : rowStatus} seed={r.id.length} />
                    <span className="sim-crow__text">
                      <span className="sim-crow__title">{r.title}</span>
                      <span className="sim-crow__sub">
                        <span className="sim-head sim-ink" data-shape={def.shape}>
                          {def.name}
                        </span>
                        {r.tone === 'live' ? (
                          <Live color={shapeInk[def.shape]}>{r.sub}</Live>
                        ) : (
                          <span style={{ color: r.tone === 'ask' ? 'var(--s-amber-t)' : 'var(--s-so)' }}>{r.sub}</span>
                        )}
                      </span>
                    </span>
                  </button>
                  {inline && need ? (
                    <span className="sim-crow__act">
                      <button type="button" className="sim-btn sim-btn--sm" data-tone="amber" onClick={() => resolve(need.id, 'approved')}>
                        {t('home.approve')}
                      </button>
                      <button type="button" className="sim-btn sim-btn--sm sim-btn--ghost" onClick={() => resolve(need.id, 'declined')}>
                        {t('home.notNow')}
                      </button>
                    </span>
                  ) : (
                    <span className="sim-crow__time">{r.time}</span>
                  )}
                </div>
              );
            })}
          </section>

          <section className="sim-card sim-today" aria-label={t('home.today')}>
            <header className="sim-card__h">
              <h3>{t('home.today')}</h3>
              <button type="button" className="sim-link" onClick={() => go('routines')}>
                {t('home.seeAll')}
              </button>
            </header>
            {(['brief', 'backups', 'inbox', 'price'] as const).map((id) => {
              const r = s.routines.find((x) => x.id === id)!;
              return <TodayRow key={id} r={r} onClick={() => go('routines')} />;
            })}
          </section>
        </div>

        <div className="sim-mybots">
          <div className="sim-mybots__h">
            <h3>{t('home.yourBots')}</h3>
            <button type="button" className="sim-link">
              {t('home.botMap')}
            </button>
          </div>
          <div className="sim-mybots__row">
            {botOrder.map((id) => {
              const def = appBots[id]!;
              const b = s.bots[id]!;
              const line = id === 'saude' ? t('bot.asleepFull') : b.line;
              return (
                <button type="button" className="sim-botcard" key={id} aria-label={t('home.openChat', { name: def.name })} onClick={() => go('chat', id)}>
                  <Character shape={def.shape} size={44} status={b.status} glow={b.status === 'working' || b.status === 'thinking'} seed={botOrder.indexOf(id) + 1} />
                  <span className="sim-head sim-botcard__n sim-ink" data-shape={def.shape}>
                    {def.name}
                  </span>
                  <StatusLine status={b.status} shape={def.shape} className="sim-botcard__s">
                    {line}
                  </StatusLine>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function TodayRow({ r, onClick }: { r: Routine; onClick: () => void }) {
  const def = appBots[r.bot]!;
  const g = glyphOf[r.glyph];
  const Icon = g.Icon;
  return (
    <button type="button" className="sim-trow" onClick={onClick}>
      <Icon size={15} strokeWidth={1.9} className={g.spin ? 'sim-spin' : undefined} style={{ color: g.color } as CSSProperties} />
      <span className="sim-trow__text">
        <span className="sim-trow__title">{r.title}</span>
        <span className="sim-head sim-trow__bot sim-ink" data-shape={def.shape}>
          {def.name}
        </span>
      </span>
      <Swap k={r.time} className="sim-mono sim-trow__time" >
        <span style={r.glyph === 'next' ? { color: 'var(--s-green-t)' } : undefined}>{r.time}</span>
      </Swap>
    </button>
  );
}

export type { Tone };
