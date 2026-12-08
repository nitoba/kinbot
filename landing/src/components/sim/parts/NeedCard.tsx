import { Check, CornerDownLeft, X } from 'lucide-react';
import { appBots } from '../bots';
import type { HomeBot, How, Need } from '../model/home';
import type { T } from '../types';
import { Character } from './Character';

interface Props {
  need: Need;
  bot: HomeBot;
  t: T;
  onResolve(id: string, how: How, opt?: string): void;
  /** Dense variant used inside a chat. */
  inline?: boolean;
}

/** What needs you: a command to approve, a question to answer, or a failure to retry. The decision lives in the card, never a modal. */
export function NeedCard({ need, bot, t, onResolve, inline }: Props) {
  const def = appBots[need.bot]!;
  const pending = need.state === 'pending';
  const tone = need.kind === 'failed' ? 'red' : 'amber';
  const heading =
    need.kind === 'command' ? t('need.wants', { name: def.name }) : need.kind === 'question' ? t('need.asks', { name: def.name }) : t('need.failed', { name: def.name });

  return (
    <div className="sim-need" data-tone={tone} data-state={need.state} data-inline={inline ? 'true' : undefined}>
      <div className="sim-need__top">
        <Character shape={def.shape} size={30} status={pending ? (need.kind === 'failed' ? 'stuck' : 'waiting') : bot.status} seed={need.id.length} />
        <div className="sim-need__who">
          <div className="sim-need__meta">
            <span className="sim-head sim-ink" data-shape={def.shape}>
              {def.name}
            </span>
            <span className="sim-need__where">· {need.where}</span>
          </div>
          <div className="sim-need__title">{need.kind === 'question' ? need.title : need.title}</div>
        </div>
        <span className="sim-need__ago">{need.ago}</span>
      </div>

      {pending ? (
        <>
          <div className="sim-need__sr">{heading}</div>
          {need.kind === 'command' ? (
            <div className="sim-need__code sim-mono">
              <span aria-hidden="true">$ </span>
              {need.detail}
            </div>
          ) : (
            <div className="sim-need__detail">{need.detail}</div>
          )}
          {need.why ? <div className="sim-need__why">{need.why}</div> : null}
          <div className="sim-need__actions">
            {need.kind === 'command' ? (
              <>
                <button type="button" className="sim-btn" data-tone="amber" onClick={() => onResolve(need.id, 'approved')}>
                  {t('need.approveRun')}
                  <CornerDownLeft size={13} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <button type="button" className="sim-btn sim-btn--ghost" onClick={() => onResolve(need.id, 'declined')}>
                  {t('need.decline')}
                </button>
              </>
            ) : null}
            {need.kind === 'question' ? (
              <>
                {need.options?.map((o) => (
                  <button key={o} type="button" className="sim-btn sim-btn--chip" onClick={() => onResolve(need.id, 'answered', o)}>
                    {o}
                  </button>
                ))}
              </>
            ) : null}
            {need.kind === 'failed' ? (
              <>
                <button type="button" className="sim-btn" data-tone="amber" onClick={() => onResolve(need.id, 'approved')}>
                  {t('need.tryAgain')}
                </button>
                <button type="button" className="sim-btn sim-btn--ghost" onClick={() => onResolve(need.id, 'declined')}>
                  {t('need.notNow')}
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : (
        <div className="sim-need__done">
          {need.state === 'declined' ? <X size={14} strokeWidth={2.4} aria-hidden="true" /> : <Check size={14} strokeWidth={2.6} aria-hidden="true" />}
          <span>
            {need.state === 'approved'
              ? need.kind === 'failed'
                ? t('need.retrying')
                : t('need.approved')
              : need.state === 'declined'
                ? t('need.declined')
                : t('need.answered', { opt: need.chosen ?? '' })}
          </span>
          <span className="sim-need__live">{bot.line}</span>
        </div>
      )}
    </div>
  );
}
