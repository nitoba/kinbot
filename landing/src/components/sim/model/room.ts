import { dayBots } from '../bots';
import { enqueue } from '../engine';
import { mentioned } from '../replies';
import type { BaseState, Model, Msg, Status, T, ToolRun } from '../types';
import { baseState, makeMsg, oldMsg } from './common';

export type RoomBot = 'atlas' | 'nina' | 'dev';
export const roomBots: RoomBot[] = ['atlas', 'nina', 'dev'];

export interface RMsg extends Msg {
  tools: ToolRun[];
}
export interface Edge {
  /** How many times work changed hands along this line. */
  count: number;
  /** Becomes true on the first handoff: the line draws in 600 ms. */
  drawn: boolean;
  /** Bumped on every handoff so the travelling pulse replays. */
  pulse: number;
  dir: 'ab' | 'ba';
}
export interface Plan {
  flight: string | null;
  stay: string | null;
  days: string | null;
  total: string | null;
}

export type RoomEv =
  | { t: 'bot'; id: RoomBot; status: Status; line?: string }
  | { t: 'say'; who: RoomBot | 'you'; text: string; typing?: number; speed?: number }
  | { t: 'tool'; who: RoomBot; id: string; label: string; done?: string }
  | { t: 'toolDone'; id: string; done: string }
  | { t: 'handoff'; from: RoomBot; to: RoomBot }
  | { t: 'plan'; key: keyof Plan; value: string }
  | { t: 'ask' }
  | { t: 'resolve'; how: 'approved' | 'declined' }
  | { t: 'hl'; id: RoomBot }
  | { t: 'draft'; text: string }
  | { t: 'send'; text: string }
  | { t: 'react'; bot: RoomBot; text: string; tool: string; toolDone: string };

export interface RoomState extends BaseState<RoomEv> {
  bots: Record<RoomBot, { status: Status; line: string }>;
  msgs: RMsg[];
  edges: Record<string, Edge>;
  plan: Plan;
  ask: null | { state: 'pending' | 'approved' | 'declined' };
  hl: RoomBot | null;
  draft: string;
  seq: number;
  nonce: number;
}

export const edgeKey = (a: RoomBot, b: RoomBot): string => [a, b].sort().join('-');
export const edgeIds = ['atlas-dev', 'dev-nina', 'atlas-nina'] as const;

function initial(t: T, instant: boolean): RoomState {
  return {
    ...baseState<RoomEv>(instant),
    bots: {
      atlas: { status: 'ready', line: t('room.status.ready') },
      nina: { status: 'ready', line: t('room.status.ready') },
      dev: { status: 'ready', line: t('room.status.ready') },
    },
    msgs: [{ ...oldMsg(0, 'you', t('room.u0')), tools: [] }],
    edges: Object.fromEntries(edgeIds.map((id) => [id, { count: 0, drawn: false, pulse: 0, dir: 'ab' as const }])),
    plan: { flight: null, stay: null, days: null, total: null },
    ask: null,
    hl: null,
    draft: '',
    seq: 1,
    nonce: 0,
  };
}

function append(s: RoomState, who: string, text: string, typing: number, speed: number): RoomState {
  const seq = s.seq + 1;
  const m = makeMsg(s, seq, who, text, typing, speed);
  return { ...s, seq, msgs: [...s.msgs, { ...m.msg, tools: [] }], liveUntil: m.liveUntil, nonce: s.nonce + 1 };
}

function reduce(s: RoomState, ev: RoomEv, t: T): RoomState {
  switch (ev.t) {
    case 'bot':
      return { ...s, bots: { ...s.bots, [ev.id]: { status: ev.status, line: ev.line ?? s.bots[ev.id].line } } };
    case 'say':
      return append(s, ev.who, ev.text, ev.typing ?? 800, ev.speed ?? 38);
    case 'tool': {
      const idx = [...s.msgs].reverse().findIndex((m) => m.who === ev.who);
      if (idx < 0) return s;
      const at = s.msgs.length - 1 - idx;
      const run: ToolRun = { id: ev.id, label: ev.label, doneLabel: ev.done, startedAt: s.now };
      const msgs = s.msgs.map((m, i) => (i === at ? { ...m, tools: [...m.tools, run] } : m));
      return { ...s, msgs, nonce: s.nonce + 1 };
    }
    case 'toolDone':
      return {
        ...s,
        msgs: s.msgs.map((m) => ({ ...m, tools: m.tools.map((x) => (x.id === ev.id ? { ...x, doneAt: s.now, doneLabel: ev.done } : x)) })),
        nonce: s.nonce + 1,
      };
    case 'handoff': {
      const key = edgeKey(ev.from, ev.to);
      const e = s.edges[key]!;
      return {
        ...s,
        edges: { ...s.edges, [key]: { count: e.count + 1, drawn: true, pulse: e.pulse + 1, dir: [ev.from, ev.to].sort()[0] === ev.from ? 'ab' : 'ba' } },
      };
    }
    case 'plan':
      return { ...s, plan: { ...s.plan, [ev.key]: ev.value } };
    case 'ask':
      return { ...s, ask: { state: 'pending' }, nonce: s.nonce + 1 };
    case 'resolve': {
      if (!s.ask || s.ask.state !== 'pending') return s;
      const ok = ev.how === 'approved';
      let next: RoomState = { ...s, ask: { state: ev.how }, nonce: s.nonce + 1 };
      next = { ...next, bots: { ...next.bots, dev: { status: ok ? 'working' : 'ready', line: ok ? t('room.tool.hold') : t('room.status.ready') } } };
      if (ok) {
        next = enqueue(next, 500, { t: 'tool', who: 'dev', id: 'hold', label: t('room.tool.hold') });
        next = enqueue(next, 2200, { t: 'toolDone', id: 'hold', done: t('room.tool.holdDone') });
        next = enqueue(next, 2300, { t: 'bot', id: 'dev', status: 'done', line: t('room.status.done') });
      }
      return enqueue(next, ok ? 300 : 450, { t: 'say', who: 'dev', text: ok ? t('room.d4') : t('room.d5') });
    }
    case 'hl':
      return { ...s, hl: s.hl === ev.id ? null : ev.id };
    case 'draft':
      return { ...s, draft: ev.text };
    case 'send': {
      const text = ev.text.trim();
      if (!text) return s;
      let next = append({ ...s, draft: '' }, 'you', text, 0, 0);
      const pick: RoomBot =
        mentioned(text, Object.values(dayBots)) as RoomBot | null ??
        (/flight|voo|fly|airport|aeroporto/i.test(text) ? 'atlas' : /hotel|stay|hospedag|bed|cama/i.test(text) ? 'nina' : 'dev');
      next = { ...next, bots: { ...next.bots, [pick]: { status: 'thinking', line: t('room.status.thinking') } } };
      return enqueue(next, 700, { t: 'react', bot: pick, text: t(`room.reply.${pick}`), tool: t('room.reply.tool'), toolDone: t('room.reply.toolDone') });
    }
    case 'react': {
      let next = append(s, ev.bot, ev.text, 650, 38);
      const id = `r${next.seq}`;
      next = { ...next, bots: { ...next.bots, [ev.bot]: { status: 'working', line: ev.tool } } };
      next = enqueue(next, 900, { t: 'tool', who: ev.bot, id, label: ev.tool });
      next = enqueue(next, 2700, { t: 'toolDone', id, done: ev.toolDone });
      next = enqueue(next, 2800, { t: 'bot', id: ev.bot, status: 'ready', line: t('room.status.ready') });
      if (ev.bot !== 'dev') next = enqueue(next, 2800, { t: 'handoff', from: ev.bot, to: 'dev' });
      return next;
    }
  }
}

export const roomModel: Model<RoomState, RoomEv> = { init: initial, reduce };
