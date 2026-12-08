import { Fragment, useMemo } from 'react';
import { ArrowUp, AtSign, Check, Hand, Hash, House, Mic, MessagesSquare, Plus, Slash } from 'lucide-react';
import { dayBots } from '../bots';
import { makeT } from '../copy';
import { useEngine } from '../engine';
import { roomBots, roomModel, type RMsg, type RoomBot, type RoomState } from '../model/room';
import { BotMap } from '../parts/BotMap';
import { Character, FaceStack } from '../parts/Character';
import { Live, Streamed, Swap, useStick } from '../parts/Bits';
import { StatusDot, StatusPill } from '../parts/StatusPill';
import { ToolRow } from '../parts/ToolRow';
import { ROOM_DURATION, roomScript } from '../script';
import type { Locale, T } from '../types';

interface Props {
  locale: Locale;
  playing: boolean;
  reduced: boolean;
  frozenAt: number | null;
  compact: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

function mentions(text: string) {
  const parts = text.split(/(@[A-Za-zÀ-ÿ]+)/g);
  return parts.map((p, i) => {
    if (p.startsWith('@')) {
      const bot = Object.values(dayBots).find((b) => b.name.toLowerCase() === p.slice(1).toLowerCase());
      if (bot) {
        return (
          <span key={i} className="sim-mention sim-ink" data-shape={bot.shape}>
            {p}
          </span>
        );
      }
    }
    return <Fragment key={i}>{p}</Fragment>;
  });
}

export function RoomScene({ locale, playing, reduced, frozenAt }: Props) {
  const t = useMemo(() => makeT(locale), [locale]);
  const script = useMemo(() => roomScript(t), [t]);
  const { state: s, send, engage, fading } = useEngine({
    scene: 'room',
    model: roomModel,
    script,
    duration: ROOM_DURATION,
    hold: 6500,
    t,
    playing,
    reduced,
    frozenAt,
  });
  const pin = useStick(`${s.nonce}-${Math.floor(s.now / 160)}`);
  const asking = s.ask?.state === 'pending';
  const submit = () => send({ t: 'send', text: s.draft });

  const pillLabel = (st: RoomState['bots'][RoomBot]['status']) =>
    st === 'working' ? t('room.pill.working') : st === 'thinking' ? t('room.pill.thinking') : st === 'waiting' ? t('room.pill.waiting') : st === 'done' ? t('room.pill.done') : t('room.pill.ready');

  return (
    <div className="sim-scene sim-room-scene" data-fading={fading ? 'true' : undefined} onPointerMove={engage}>
      <Rail s={s} t={t} asking={asking} />
      <div className="sim-rpage">
        <section className="sim-rchat" aria-label={t('room.name')}>
          <header className="sim-rhead">
            <Hash size={15} strokeWidth={2} className="sim-rhead__h" />
            <span className="sim-rhead__n">{t('room.name')}</span>
            <span className="sim-rhead__k">{t('room.channel')}</span>
            <span style={{ flex: 1 }} />
            <div className="sim-rhead__pills" role="list">
              {roomBots.map((id) => {
                const def = dayBots[id]!;
                const b = s.bots[id];
                return (
                  <button
                    type="button"
                    role="listitem"
                    key={id}
                    className="sim-mpill"
                    data-on={s.hl === id ? 'true' : undefined}
                    aria-pressed={s.hl === id}
                    aria-label={t('room.mapNode', { name: def.name })}
                    onClick={() => send({ t: 'hl', id })}
                  >
                    <Character shape={def.shape} size={20} status={b.status} badge={false} seed={roomBots.indexOf(id)} />
                    <span className="sim-head sim-ink" data-shape={def.shape}>
                      {def.name}
                    </span>
                    <StatusDot status={b.status} />
                  </button>
                );
              })}
            </div>
          </header>

          <div className="sim-rthread" ref={pin} aria-live="off">
            <div className="sim-rthread__col">
              {s.msgs.map((m) => (
                <RoomMsgView key={m.id} m={m} s={s} t={t} />
              ))}
              {s.ask ? (
                <div className="sim-rask" data-state={s.ask.state}>
                  <div className="sim-rask__top">
                    <Character shape={dayBots.dev!.shape} size={28} status={asking ? 'waiting' : s.bots.dev.status} seed={5} />
                    <div>
                      <div className="sim-rask__t">{t('room.ask.title')}</div>
                      <div className="sim-rask__d">{t('room.ask.detail')}</div>
                    </div>
                  </div>
                  {asking ? (
                    <div className="sim-rask__a">
                      <button type="button" className="sim-btn" data-tone="amber" onClick={() => send({ t: 'resolve', how: 'approved' })}>
                        {t('room.ask.approve')}
                      </button>
                      <button type="button" className="sim-btn sim-btn--ghost" onClick={() => send({ t: 'resolve', how: 'declined' })}>
                        {t('room.ask.notNow')}
                      </button>
                    </div>
                  ) : (
                    <div className="sim-rask__done">
                      <Check size={13} strokeWidth={2.6} aria-hidden="true" />
                      {s.ask.state === 'approved' ? t('room.ask.done') : t('room.ask.no')}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          <form
            className="sim-rcomp"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <input
              value={s.draft}
              onChange={(e) => send({ t: 'draft', text: e.target.value })}
              placeholder={t('room.placeholder')}
              aria-label={t('room.ask')}
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="send"
            />
            <div className="sim-rcomp__row">
              <button type="button" className="sim-iconbtn sim-iconbtn--lg" aria-label="+">
                <Plus size={15} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="sim-iconbtn sim-iconbtn--lg"
                aria-label={t('home.mention')}
                onClick={() => send({ t: 'draft', text: `${s.draft}${s.draft && !s.draft.endsWith(' ') ? ' ' : ''}@Dev ` })}
              >
                <AtSign size={15} strokeWidth={1.9} />
              </button>
              <button type="button" className="sim-iconbtn sim-iconbtn--lg" aria-label="/">
                <Slash size={15} strokeWidth={1.9} />
              </button>
              <button type="button" className="sim-iconbtn sim-iconbtn--lg" aria-label="mic">
                <Mic size={15} strokeWidth={1.9} />
              </button>
              <span style={{ flex: 1 }} />
              <button type="submit" className="sim-send sim-send--sm" data-ready={s.draft.trim() ? 'true' : undefined} aria-label={t('home.send')}>
                <ArrowUp size={16} strokeWidth={2} />
              </button>
            </div>
          </form>
        </section>

        <aside className="sim-rside">
          <header className="sim-rside__h">
            <span className="sim-head">{t('room.plan.head')}</span>
            <span className="sim-rside__s">{t('room.topic')}</span>
          </header>
          <div className="sim-plan">
            <PlanRow who="atlas" label={t('room.plan.flight')} value={s.plan.flight} s={s} t={t} pill={pillLabel(s.bots.atlas.status)} />
            <PlanRow who="nina" label={t('room.plan.stay')} value={s.plan.stay} s={s} t={t} pill={pillLabel(s.bots.nina.status)} />
            <PlanRow who="dev" label={t('room.plan.days')} value={s.plan.days} s={s} t={t} pill={pillLabel(s.bots.dev.status)} />
            <div className="sim-plan__total">
              <span>{t('room.total')}</span>
              {s.plan.total ? (
                <Swap k={s.plan.total} className="sim-head sim-plan__sum">
                  {s.plan.total}
                </Swap>
              ) : (
                <span className="sim-plan__sk" />
              )}
            </div>
          </div>
          <BotMap s={s} t={t} onNode={(id) => send({ t: 'hl', id })} />
        </aside>
      </div>
    </div>
  );
}

function PlanRow({ who, label, value, s, t, pill }: { who: RoomBot; label: string; value: string | null; s: RoomState; t: T; pill: string }) {
  const def = dayBots[who]!;
  const b = s.bots[who];
  const working = b.status === 'working' || b.status === 'thinking';
  return (
    <div className="sim-prow" data-set={value ? 'true' : undefined} data-dim={s.hl && s.hl !== who ? 'true' : undefined}>
      <Character shape={def.shape} size={26} status={b.status} seed={roomBots.indexOf(who) + 3} />
      <div className="sim-prow__t">
        <span className="sim-prow__l">{label}</span>
        {value ? (
          <Swap k={value} className="sim-prow__v">
            {value}
          </Swap>
        ) : (
          <span className="sim-prow__sk">
            {working ? <Live color="var(--s-so)">{b.line}</Live> : <span>{t('room.plan.pending')}</span>}
          </span>
        )}
      </div>
      <StatusPill status={b.status} label={pill} />
    </div>
  );
}

function RoomMsgView({ m, s, t }: { m: RMsg; s: RoomState; t: T }) {
  const mine = m.who === 'you';
  const def = mine ? null : dayBots[m.who]!;
  const mins = Math.max(0, Math.floor(m.at / 5000));
  const dim = s.hl !== null && s.hl !== m.who;
  return (
    <div className="sim-rmsg" data-mine={mine ? 'true' : undefined} data-dim={dim ? 'true' : undefined} data-new={m.at >= 0 ? 'true' : undefined}>
      {def ? <Character shape={def.shape} size={30} status={s.bots[m.who as RoomBot].status} badge={false} seed={roomBots.indexOf(m.who as RoomBot)} /> : <span className="sim-me sim-me--lg">N</span>}
      <div className="sim-rmsg__c">
        <div className="sim-rmsg__meta">
          {def ? (
            <b className="sim-head sim-ink" data-shape={def.shape}>
              {def.name}
            </b>
          ) : (
            <b>{t('room.you')}</b>
          )}
          <time>{t('room.time', { m: pad(mins) })}</time>
        </div>
        <div className="sim-rmsg__b">
          <Streamed msg={m} now={s.now} className="sim-rmsg__t" render={mentions} />
        </div>
        {m.tools.map((tr) => (
          <ToolRow key={tr.id} run={tr} />
        ))}
      </div>
    </div>
  );
}

function Rail({ s, t, asking }: { s: RoomState; t: T; asking: boolean }) {
  return (
    <nav className="sim-rail" aria-label="Kinbot">
      <img className="sim-mark sim-mark--dark" src="/assets/logo/mark-dark-ok.svg" width={34} height={34} alt="" draggable={false} />
      <img className="sim-mark sim-mark--light" src="/assets/logo/mark-light-ok.svg" width={34} height={34} alt="" draggable={false} />
      <button type="button" className="sim-rail__b" aria-label={t('nav.home')}>
        <House size={19} strokeWidth={1.7} />
      </button>
      <button type="button" className="sim-rail__b" aria-label={t('nav.needs')} data-amber={asking ? 'true' : undefined}>
        <Hand size={19} strokeWidth={1.7} />
        {asking ? (
          <span className="sim-rail__badge" key="1">
            1
          </span>
        ) : null}
      </button>
      <button type="button" className="sim-rail__b" aria-label={t('nav.chats')}>
        <MessagesSquare size={19} strokeWidth={1.7} />
      </button>
      <i className="sim-rail__rule" />
      {roomBots.map((id) => {
        const def = dayBots[id]!;
        return (
          <button type="button" key={id} className="sim-rail__bot" aria-label={def.name}>
            <Character shape={def.shape} size={34} status={s.bots[id].status} seed={roomBots.indexOf(id)} />
          </button>
        );
      })}
      <button type="button" className="sim-rail__add" aria-label={t('nav.newBot')}>
        <Plus size={15} strokeWidth={1.8} />
      </button>
      <i className="sim-rail__rule" />
      <button type="button" className="sim-rail__room" aria-label={t('room.name')} data-on="true" aria-current="page">
        <Hash size={15} strokeWidth={2} />
        <FaceStack shapes={roomBots.map((id) => dayBots[id]!.shape)} size={11} overlap={3} />
      </button>
      <span style={{ flex: 1 }} />
      <span className="sim-me">N</span>
    </nav>
  );
}

