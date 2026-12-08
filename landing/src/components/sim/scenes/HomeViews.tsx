import { ArrowLeft, ArrowUp, CalendarClock, Hand, Plus } from 'lucide-react';
import { appBots } from '../bots';
import type { makeT } from '../copy';
import type { useEngine } from '../engine';
import { pendingNeeds, type HomeEv, type HomeState, type Need, type View } from '../model/home';
import { Character } from '../parts/Character';
import { Streamed, Swap, useStick } from '../parts/Bits';
import { NeedCard } from '../parts/NeedCard';
import { StatusLine } from '../parts/StatusLine';

type TFn = ReturnType<typeof makeT>;
type Send = ReturnType<typeof useEngine<HomeState, HomeEv>>['send'];
type Resolve = (id: string, how: 'approved' | 'declined' | 'answered', opt?: string) => void;
type Go = (view: View, bot?: string) => void;

function PageHead({ icon, title, sub, children }: { icon: React.ReactNode; title: string; sub: string; children?: React.ReactNode }) {
  return (
    <header className="sim-phead">
      <span className="sim-phead__i">{icon}</span>
      <div className="sim-phead__t">
        <h2 className="sim-head">{title}</h2>
        <p>
          <Swap k={sub}>{sub}</Swap>
        </p>
      </div>
      {children}
    </header>
  );
}

/* --------------------------------- Needs you --------------------------------- */

export function NeedsView({ s, t, resolve }: { s: HomeState; t: TFn; resolve: Resolve; go: Go }) {
  const pending = pendingNeeds(s);
  const sub = pending.length === 0 ? t('need.sub0') : pending.length === 1 ? t('need.sub1') : t('need.sub', { n: pending.length });
  const groups: Array<['today' | 'earlier', Need[]]> = [
    ['today', s.needs.filter((n) => n.group === 'today')],
    ['earlier', s.needs.filter((n) => n.group === 'earlier')],
  ];
  return (
    <div className="sim-view">
      <PageHead icon={<Hand size={20} strokeWidth={1.8} />} title={t('need.title')} sub={sub} />
      <div className="sim-view__scroll">
        {pending.length === 0 ? (
          <div className="sim-clear">
            <img src="/assets/faces/kinbot-happy.png" width={96} height={96} alt="" draggable={false} />
            <div className="sim-head sim-clear__t">{t('need.clear')}</div>
            <p>{t('need.clearSub')}</p>
          </div>
        ) : null}
        {groups.map(([g, list]) =>
          list.length ? (
            <section key={g} className="sim-group">
              <h3>{g === 'today' ? t('need.today') : t('need.earlier')}</h3>
              {list.map((n) => (
                <NeedCard key={n.id} need={n} bot={s.bots[n.bot]!} t={t} onResolve={resolve} />
              ))}
            </section>
          ) : null,
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- Routines ---------------------------------- */

export function RoutinesView({ s, t, send }: { s: HomeState; t: TFn; send: Send }) {
  const running = s.routines.some((r) => r.state === 'running');
  const sub = running ? t('routines.subRunning') : t('routines.sub', { n: s.stat.label === 'minutes' ? parseInt(s.stat.minutes, 10) || 38 : 38 });
  const groups: Array<['daily' | 'weekly' | 'events', string]> = [
    ['daily', t('routines.daily')],
    ['weekly', t('routines.weekly')],
    ['events', t('routines.events')],
  ];
  const chip = (r: HomeState['routines'][number]) => {
    if (!r.on) return { label: t('routines.paused'), tone: 'muted' };
    if (r.state === 'running') return { label: t('routines.runningNow'), tone: 'green' };
    if (r.state === 'failed') return { label: t('routines.failed'), tone: 'red' };
    if (r.state === 'needs') return { label: t('routines.needs'), tone: 'amber' };
    if (r.state === 'paused') return { label: t('routines.paused'), tone: 'muted' };
    return { label: t('routines.sched'), tone: 'green' };
  };
  return (
    <div className="sim-view">
      <PageHead icon={<CalendarClock size={20} strokeWidth={1.8} />} title={t('routines.title')} sub={sub}>
        <span style={{ flex: 1 }} />
        <button type="button" className="sim-btn sim-btn--outline">
          <Plus size={14} strokeWidth={2} />
          {t('routines.new')}
        </button>
      </PageHead>
      <div className="sim-view__scroll">
        {groups.map(([g, label]) => {
          const list = s.routines.filter((r) => r.group === g && r.every);
          if (!list.length) return null;
          return (
            <section key={g} className="sim-group">
              <h3>{label}</h3>
              {list.map((r) => {
                const def = appBots[r.bot]!;
                const c = chip(r);
                const status = r.state === 'running' ? 'working' : r.state === 'failed' ? 'stuck' : r.on ? 'ready' : 'asleep';
                return (
                  <div className="sim-rrow" key={r.id} data-state={r.on ? r.state : 'paused'}>
                    <Character shape={def.shape} size={34} status={status} seed={r.id.length} badge={false} />
                    <div className="sim-rrow__t">
                      <span className="sim-rrow__title">{r.title}</span>
                      <span className="sim-rrow__meta">
                        <CalendarClock size={12} strokeWidth={1.8} aria-hidden="true" />
                        {r.every} ·{' '}
                        <span className="sim-head sim-ink" data-shape={def.shape}>
                          {def.name}
                        </span>
                      </span>
                    </div>
                    <Swap k={c.label} className="sim-chip" >
                      <span data-tone={c.tone}>{c.label}</span>
                    </Swap>
                    <span className="sim-rrow__note">
                      <Swap k={r.note}>{r.note}</Swap>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={r.on}
                      aria-label={t('routines.toggle', { name: r.title })}
                      className="sim-switch"
                      data-on={r.on ? 'true' : undefined}
                      onClick={() => send({ t: 'toggle', id: r.id })}
                    >
                      <i />
                    </button>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------ Chat ------------------------------------ */

export function ChatView({ s, t, send, resolve, go }: { s: HomeState; t: TFn; send: Send; resolve: Resolve; go: Go }) {
  const id = s.chatBot;
  const def = appBots[id]!;
  const bot = s.bots[id]!;
  const msgs = s.chats[id] ?? [];
  const needs = s.needs.filter((n) => n.bot === id);
  const scroll = useStick(`${msgs.length}-${s.nonce}-${needs.map((n) => n.state).join()}`);
  const submit = () => send({ t: 'send', text: s.draft, bot: id });
  return (
    <div className="sim-view sim-chat">
      <header className="sim-chat__h">
        <button type="button" className="sim-btn sim-btn--ghost sim-chat__back" onClick={() => go('home')}>
          <ArrowLeft size={15} strokeWidth={2} />
          {t('chat.back')}
        </button>
        <Character shape={def.shape} size={36} status={bot.status} seed={2} />
        <div className="sim-chat__who">
          <h2 className="sim-head">{def.name}</h2>
          <StatusLine status={bot.status} shape={def.shape} className="sim-chat__status">
            {bot.line}
          </StatusLine>
        </div>
      </header>
      <div className="sim-chat__scroll" ref={scroll} aria-live="off">
        <div className="sim-chat__col">
          {msgs.map((m) => {
            const mine = m.who === 'you';
            return (
              <div className="sim-msg" key={m.id} data-mine={mine ? 'true' : undefined} style={m.at >= 0 ? { animation: 'sim-rise 220ms var(--ease) both' } : undefined}>
                {mine ? <span className="sim-me sim-me--lg">N</span> : <Character shape={def.shape} size={30} badge={false} seed={4} />}
                <div className="sim-msg__c">
                  <div className="sim-msg__meta">
                    {mine ? <b>{t('chat.you')}</b> : <b className="sim-head sim-ink" data-shape={def.shape}>{def.name}</b>}
                    <time>{m.at < 0 ? '1:02 PM' : t('home.now')}</time>
                  </div>
                  <div className="sim-msg__b">
                    <Streamed msg={m} now={s.now} />
                  </div>
                </div>
              </div>
            );
          })}
          {needs.map((n) => (
            <div className="sim-chat__need" key={n.id}>
              <NeedCard need={n} bot={bot} t={t} onResolve={resolve} inline />
            </div>
          ))}
        </div>
      </div>
      <form
        className="sim-chat__composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          value={s.draft}
          onChange={(e) => send({ t: 'draft', text: e.target.value })}
          placeholder={t('chat.placeholder', { name: def.name })}
          aria-label={t('chat.placeholder', { name: def.name })}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
        />
        <button type="submit" className="sim-send" data-ready={s.draft.trim() ? 'true' : undefined} aria-label={t('home.send')}>
          <ArrowUp size={17} strokeWidth={2} />
        </button>
      </form>
    </div>
  );
}
