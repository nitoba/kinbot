import { useMemo, type ReactNode } from 'react';
import { Aperture, ArrowRight, Asterisk, Check, LoaderCircle, MousePointer2, Sparkles, SquareTerminal } from 'lucide-react';
import { makeT } from '../copy';
import { useEngine } from '../engine';
import { connectModel, connectedCount, progressAt, provIds, type CrewMood, type ConnectState, type ProvId } from '../model/connect';
import { Character } from '../parts/Character';
import { Live, Swap } from '../parts/Bits';
import { CONNECT_DURATION, connectScript } from '../script';
import type { Locale, Shape, Status, T } from '../types';

interface Props {
  locale: Locale;
  playing: boolean;
  reduced: boolean;
  frozenAt: number | null;
  compact: boolean;
}

const icon: Record<ProvId, { Icon: typeof Asterisk; color?: string; name: string }> = {
  claude: { Icon: Asterisk, color: '#ff6700', name: 'Claude' },
  chatgpt: { Icon: Aperture, name: 'ChatGPT' },
  gemini: { Icon: Sparkles, color: '#3b8cff', name: 'Gemini' },
  cursor: { Icon: MousePointer2, name: 'Cursor' },
  opencode: { Icon: SquareTerminal, name: 'OpenCode' },
};

/** The five crew faces beside Porcelana, with a size each like the board and a status for the base pose. */
const crew: Array<{ shape: Shape; size: number; base: Status }> = [
  { shape: 'hex', size: 46, base: 'working' },
  { shape: 'squircle', size: 50, base: 'ready' },
  { shape: 'sphere', size: 60, base: 'ready' },
  { shape: 'drop', size: 48, base: 'ready' },
  { shape: 'tablet', size: 46, base: 'waiting' },
];
const crewStatus = (mood: CrewMood, base: Status): Status => (mood === 'cheer' ? 'done' : mood === 'sad' ? 'asleep' : base);

export function ConnectScene({ locale, playing, reduced, frozenAt, compact }: Props) {
  const t = useMemo(() => makeT(locale), [locale]);
  const script = useMemo(() => connectScript(t), [t]);
  const { state: s, send, engage, fading } = useEngine({
    scene: 'connect',
    model: connectModel,
    script,
    duration: CONNECT_DURATION,
    hold: 5200,
    t,
    playing,
    reduced,
    frozenAt,
  });
  const n = connectedCount(s);
  const step3 = s.step === 3;

  return (
    <div className="sim-scene sim-conn" data-compact={compact ? 'true' : undefined} data-fading={fading ? 'true' : undefined} onPointerMove={engage}>
      <div className="sim-conn__panel">
        <div className="sim-conn__stage">
          <img
            key={s.host}
            className="sim-conn__host"
            src={`/assets/faces/kinbot-${s.host}.png`}
            width={160}
            height={160}
            alt=""
            draggable={false}
          />
          <div className="sim-bubble" key={s.bubble.key} role="presentation">
            <div className="sim-bubble__a">{s.bubble.a}</div>
            <div className="sim-bubble__b">{s.bubble.b}</div>
          </div>
          <div className="sim-conn__crew" aria-hidden="true">
            {crew.map((c, i) => (
              <Character
                key={`${c.shape}-${s.crew === 'cheer' ? s.hop : 0}`}
                shape={c.shape}
                size={c.size}
                status={crewStatus(s.crew, c.base)}
                badge={false}
                glow
                hop={s.crew === 'cheer'}
                seed={i}
              />
            ))}
          </div>
          <i className="sim-conn__floor" />
          <span hidden aria-hidden="true">
            {['curious', 'happy', 'celebrate', 'thinking', 'sad', 'oops'].map((m) => (
              <img key={m} src={`/assets/faces/kinbot-${m}.png`} alt="" width={1} height={1} />
            ))}
          </span>
        </div>

        <div className="sim-conn__steps">
          <span className="sim-conn__eyebrow">{step3 ? t('cn.stepOf3') : t('cn.stepOf')}</span>
          <span className="sim-conn__segs" aria-hidden="true">
            {[1, 2, 3, 4, 5, 6].map((k) => (
              <i key={k} data-s={k < s.step ? 'done' : k === s.step ? 'cur' : undefined} />
            ))}
          </span>
          <button type="button" className="sim-conn__skip" onClick={() => send({ t: 'skip' })}>
            {t('cn.skip')}
          </button>
        </div>

        <div className="sim-conn__head" key={s.step}>
          <h2 className="sim-head">{step3 ? t('cn.step3') : t('cn.title')}</h2>
          <p>{step3 ? t('cn.s3.lede') : t('cn.lede')}</p>
        </div>

        {step3 ? (
          <div className="sim-conn__first">
            <Character shape="squircle" size={84} status="ready" glow seed={3} />
            <div className="sim-bubble sim-bubble--static">
              <div className="sim-bubble__a">
                <b className="sim-head sim-ink" data-shape="squircle">
                  Pip
                </b>{' '}
                · {t('cn.s3.hello')}
              </div>
            </div>
          </div>
        ) : (
          <div className="sim-conn__list" role="list" aria-live="off">
            {provIds.map((id) => (
              <ProviderRow key={id} id={id} s={s} t={t} onClick={() => send({ t: 'click', id })} />
            ))}
          </div>
        )}

        <div className="sim-conn__foot">
          <button type="button" className="sim-btn" onClick={step3 ? () => send({ t: 'back' }) : undefined}>
            {t('cn.back')}
          </button>
          <span style={{ flex: 1 }} />
          <span className="sim-conn__note">
            <Swap k={n}>{n === 0 ? t('cn.zero') : n === 1 ? t('cn.n1') : t('cn.n', { n })}</Swap>
          </span>
          <button
            type="button"
            className="sim-btn sim-conn__next"
            data-tone="primary"
            data-press={s.press === 'continue' ? 'true' : undefined}
            data-pulse={s.pulse && n > 0 && !step3 ? 'true' : undefined}
            aria-disabled={n === 0 || step3}
            onClick={() => send({ t: 'next' })}
          >
            {step3 ? t('cn.s3.create') : t('cn.continue')}
            <ArrowRight size={16} strokeWidth={2} aria-hidden="true" />
            {s.press === 'continue' ? <Cursor /> : null}
          </button>
        </div>
      </div>
    </div>
  );
}

function Cursor() {
  return (
    <span className="sim-cursor" aria-hidden="true">
      <MousePointer2 size={18} strokeWidth={1.6} fill="currentColor" />
    </span>
  );
}

function ProviderRow({ id, s, t, onClick }: { id: ProvId; s: ConnectState; t: T; onClick: () => void }) {
  const p = s.provs[id];
  const { Icon, color, name } = icon[id];
  const pct = progressAt(p, s.now);
  let detail: ReactNode;
  let right: ReactNode = null;
  let bar = false;

  switch (p.status) {
    case 'checking':
      detail = <Live>{id === 'claude' ? t('cn.claude.sub') : t('cn.checking')}</Live>;
      right = <LoaderCircle size={16} strokeWidth={2.2} className="sim-spin sim-conn__spin" aria-hidden="true" />;
      break;
    case 'connected':
      detail = t(`cn.${id}.email`);
      right = (
        <span className="sim-conn__chip" data-tone="green">
          <Check size={12} strokeWidth={2.8} aria-hidden="true" />
          {t('cn.connected')}
        </span>
      );
      break;
    case 'needs':
      detail = t(`cn.${id}.sub`);
      right = (
        <>
          <span className="sim-conn__chip" data-tone="amber">
            {t('cn.needsSignin')}
          </span>
          <ConnectButton label={t('cn.signin')} aria={t('cn.connect', { name })} press={s.press === id} onClick={onClick} />
        </>
      );
      break;
    case 'install':
      detail = t(`cn.${id}.sub`);
      right = <ConnectButton label={t('cn.install')} aria={t('cn.connect', { name })} press={s.press === id} onClick={onClick} />;
      break;
    case 'signing':
      detail = <Live>{t('cn.signingIn')}</Live>;
      right = (
        <span className="sim-conn__chip" data-tone="muted">
          <LoaderCircle size={12} strokeWidth={2.4} className="sim-spin" aria-hidden="true" />
          {t('cn.signingIn')}
        </span>
      );
      break;
    case 'installing':
      detail = id === 'gemini' ? t('cn.gemini.installing', { n: pct }) : t('cn.installing.n', { n: pct });
      bar = true;
      right = (
        <button type="button" className="sim-btn" disabled aria-label={name}>
          {t('cn.view')}
        </button>
      );
      break;
  }

  return (
    <div className="sim-prov" role="listitem" data-status={p.status}>
      <span className="sim-prov__i" style={color ? { color } : undefined}>
        <Icon size={17} strokeWidth={1.9} aria-hidden="true" />
      </span>
      <span className="sim-prov__t">
        <span className="sim-prov__n">{name}</span>
        <span className="sim-prov__d" key={p.status}>
          {detail}
        </span>
        {bar ? (
          <span className="sim-prov__bar" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </span>
        ) : null}
      </span>
      <span className="sim-prov__r" key={`r-${p.status}`}>
        {right}
      </span>
    </div>
  );
}

function ConnectButton({ label, aria, press, onClick }: { label: string; aria: string; press: boolean; onClick: () => void }) {
  return (
    <button type="button" className="sim-btn sim-prov__btn" data-press={press ? 'true' : undefined} aria-label={aria} onClick={onClick}>
      {label}
      {press ? <Cursor /> : null}
    </button>
  );
}

