import { ArrowLeftRight } from 'lucide-react';
import { dayBots } from '../bots';
import { edgeIds, roomBots, type Edge, type RoomBot, type RoomState } from '../model/room';
import type { T } from '../types';
import { Character } from './Character';

/** Node centres inside the 300 x 150 drawing area. The HTML overlay uses the same numbers as percentages, so the drawing scales as one piece. */
const W = 300;
const H = 150;
const POS: Record<RoomBot, { x: number; y: number }> = {
  atlas: { x: 58, y: 40 },
  nina: { x: 242, y: 40 },
  dev: { x: 150, y: 104 },
};

const ENDS: Record<string, [RoomBot, RoomBot]> = {
  'atlas-dev': ['atlas', 'dev'],
  'dev-nina': ['dev', 'nina'],
  'atlas-nina': ['atlas', 'nina'],
};

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

function path(a: RoomBot, b: RoomBot): string {
  const p = POS[a];
  const q = POS[b];
  // Lines leave the face a little below its centre so they read as a link, not as a strikethrough.
  const mx = (p.x + q.x) / 2;
  const my = (p.y + q.y) / 2;
  const bend = a === 'atlas' && b === 'nina' ? -10 : 0;
  return `M${p.x} ${p.y + 6} Q${mx} ${my + bend + 4} ${q.x} ${q.y + 6}`;
}

interface Props {
  s: RoomState;
  t: T;
  onNode(id: RoomBot): void;
}

/** The Bot map, a flush section of the room's right column: who works with whom. Lines draw in 600 ms when work changes hands; faces pulse while working. */
export function BotMap({ s, t, onNode }: Props) {
  return (
    <section className="sim-rmap" aria-label={t('room.map')}>
      <header className="sim-rmap__h">
        <span>
          <span className="sim-head sim-rmap__t">{t('room.map')}</span>
          <span className="sim-rmap__s">{t('room.mapSub')}</span>
        </span>
        <i className="sim-rmap__live" aria-hidden="true" />
      </header>
      <div className="sim-rmap__body">
        <div className="sim-rmap__canvas">
          <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className="sim-rmap__svg">
            {edgeIds.map((id) => {
              const [a, b] = ENDS[id]!;
              const e: Edge = s.edges[id]!;
              const d = path(a, b);
              const lot = e.count >= 3;
              return (
                <g key={id}>
                  <path d={d} className="sim-edge sim-edge--ghost" fill="none" pathLength={1} />
                  <path d={d} className="sim-edge" data-drawn={e.drawn ? 'true' : 'false'} data-lot={lot ? 'true' : undefined} fill="none" pathLength={1} />
                  {e.pulse > 0 ? <path key={e.pulse} d={d} className="sim-edge sim-edge--pulse" data-dir={e.dir} fill="none" pathLength={1} /> : null}
                </g>
              );
            })}
          </svg>
        {edgeIds.map((id) => {
          const [a, b] = ENDS[id]!;
          const e = s.edges[id]!;
          const p = POS[a];
          const q = POS[b];
          const bend = a === 'atlas' && b === 'nina' ? -10 : 0;
          return e.count > 0 ? (
            <span
              key={id}
              className="sim-edge-label"
              data-lot={e.count >= 3 ? 'true' : undefined}
              style={{ left: pct((p.x + q.x) / 2, W), top: pct((p.y + q.y) / 2 + bend / 2 + 6, H) }}
              title={t('room.handoff', { from: dayBots[a]!.name, to: dayBots[b]!.name })}
            >
              <ArrowLeftRight size={10} strokeWidth={2.2} aria-hidden="true" />
              <b key={e.count}>{e.count}</b>
            </span>
          ) : null;
        })}
        {roomBots.map((id) => {
          const def = dayBots[id]!;
          const b = s.bots[id];
          const working = b.status === 'working' || b.status === 'thinking';
          return (
            <button
              type="button"
              key={id}
              className="sim-node"
              data-on={s.hl === id ? 'true' : undefined}
              data-dim={s.hl && s.hl !== id ? 'true' : undefined}
              aria-pressed={s.hl === id}
              aria-label={t('room.mapNode', { name: def.name })}
              style={{ left: pct(POS[id].x, W), top: pct(POS[id].y, H) }}
              onClick={() => onNode(id)}
            >
              <Character shape={def.shape} size={34} status={b.status} pulse={working} seed={roomBots.indexOf(id) + 1} />
              <span className="sim-head sim-ink sim-node__n" data-shape={def.shape}>
                {def.name}
              </span>
            </button>
          );
        })}
        </div>
      </div>
      <footer className="sim-rmap__f">
        <span>
          <i data-k="lot" />
          {t('room.legend.lot')}
        </span>
        <span>
          <i data-k="talked" />
          {t('room.legend.talked')}
        </span>
      </footer>
    </section>
  );
}
