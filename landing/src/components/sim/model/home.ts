import { appBots } from '../bots';
import { enqueue } from '../engine';
import { mentioned, pickReply } from '../replies';
import type { BaseState, Model, Msg, Status, T } from '../types';
import { baseState, makeMsg, oldMsg } from './common';

export type Tone = 'live' | 'ask' | 'muted';
export type View = 'home' | 'needs' | 'routines' | 'chat';
export type NeedKind = 'command' | 'question' | 'failed';
export type How = 'approved' | 'declined' | 'answered';
export type RoutineState = 'done' | 'failed' | 'next' | 'later' | 'running';

export interface HomeBot {
  status: Status;
  line: string;
  unread: number;
}

export interface Step {
  /** Delay (ms) after the previous step. */
  after: number;
  status?: Status;
  line?: string;
  row?: { sub: string; tone: Tone; time?: string };
}

export interface Need {
  id: string;
  bot: string;
  kind: NeedKind;
  where: string;
  title: string;
  detail: string;
  why?: string;
  ago: string;
  group: 'today' | 'earlier';
  options?: string[];
  state: 'pending' | HowResolved;
  chosen?: string | undefined;
  /** What the bot does after each answer. */
  outcome: Record<How, Step[]>;
  /** The Home row this need lives in, if it has one. */
  row?: string;
}
type HowResolved = How;

export interface HomeRow {
  id: string;
  bot: string;
  title: string;
  sub: string;
  tone: Tone;
  time: string;
  /** Show Approve / Not now right on the row. */
  inline: boolean;
  need?: string;
  fresh?: boolean;
}

export interface Routine {
  id: string;
  title: string;
  bot: string;
  every: string;
  note: string;
  state: 'schedule' | 'running' | 'failed' | 'needs' | 'paused';
  on: boolean;
  group: 'daily' | 'weekly' | 'events';
  time: string;
  glyph: RoutineState;
}

export type HomeEv =
  | { t: 'bot'; id: string; status?: Status; line?: string; unread?: number }
  | { t: 'row'; id: string; sub?: string; tone?: Tone; time?: string; inline?: boolean; title?: string }
  | { t: 'rowAdd'; row: Omit<HomeRow, 'inline' | 'fresh'> }
  | { t: 'routine'; id: string; state?: Routine['state']; glyph?: RoutineState; note?: string; time?: string }
  | { t: 'stat'; minutes: string; label: 'minutes' | 'running' | 'next' }
  | { t: 'resolve'; id: string; how: How; opt?: string | undefined }
  | { t: 'step'; id: string; how: How; n: number; opt?: string | undefined }
  | { t: 'view'; view: View; bot?: string | undefined }
  | { t: 'draft'; text: string }
  | { t: 'send'; text: string; bot?: string | undefined }
  | { t: 'reply'; bot: string; text: string }
  | { t: 'pick' }
  | { t: 'toggle'; id: string };

export interface HomeState extends BaseState<HomeEv> {
  bots: Record<string, HomeBot>;
  needs: Need[];
  rows: HomeRow[];
  routines: Routine[];
  stat: { minutes: string; label: 'minutes' | 'running' | 'next' };
  chats: Record<string, Msg[]>;
  view: View;
  chatBot: string;
  composerBot: string;
  draft: string;
  seq: number;
  /** Bumped when a count changes so badges can pop. */
  pop: number;
  chatsOpen: number;
}

export const botOrder = ['atlas', 'dev', 'financas', 'pesquisa', 'saude'] as const;
export const pendingNeeds = (s: HomeState) => s.needs.filter((n) => n.state === 'pending');
export const workingBots = (s: HomeState) => botOrder.filter((id) => s.bots[id]!.status === 'working' || s.bots[id]!.status === 'thinking');

function need(
  n: Pick<Need, 'id' | 'bot' | 'kind' | 'group' | 'ago' | 'row'> & { where: string; title: string; detail: string; why?: string; options?: string[]; outcome: Need['outcome'] },
): Need {
  return { ...n, state: 'pending' };
}

function initial(t: T, instant: boolean): HomeState {
  const L = (k: string, v?: Record<string, string | number>) => t(k, v);
  const needs: Need[] = [
    need({
      id: 'prod', bot: 'atlas', kind: 'command', group: 'today', ago: L('need.ago.2'), row: 'prod',
      where: L('row.prod'), title: L('need.prod.title'), detail: L('need.prod.detail'), why: L('need.prod.why'),
      outcome: {
        approved: [
          { after: 0, status: 'working', line: L('bot.running'), row: { sub: L('row.running'), tone: 'live', time: L('home.now') } },
          { after: 3400, status: 'done', line: L('bot.prodDone'), row: { sub: L('row.done'), tone: 'muted', time: L('home.now') } },
          { after: 3200, status: 'working', line: L('bot.comparing2') },
        ],
        declined: [{ after: 0, status: 'working', line: L('bot.comparing'), row: { sub: L('row.declined'), tone: 'muted', time: L('home.now') } }],
        answered: [],
      },
    }),
    need({
      id: 'snap', bot: 'atlas', kind: 'command', group: 'today', ago: L('need.ago.18'),
      where: L('need.snap.where'), title: L('need.snap.title'), detail: L('need.snap.detail'), why: L('need.snap.why'),
      outcome: {
        approved: [
          { after: 0, status: 'working', line: L('bot.deleting') },
          { after: 3200, status: 'done', line: L('bot.deleted') },
          { after: 3000, status: 'working', line: L('bot.comparing') },
        ],
        declined: [],
        answered: [],
      },
    }),
    need({
      id: 'session', bot: 'dev', kind: 'question', group: 'today', ago: L('need.ago.1h'), row: 'login',
      where: L('row.login'), title: L('need.session.title'), detail: L('need.session.detail'),
      options: ['iron-session', 'lucia', 'Auth.js'],
      outcome: {
        approved: [],
        declined: [{ after: 0, status: 'ready', line: L('bot.ready') }],
        answered: [
          { after: 0, status: 'working', line: L('bot.switching', { opt: '{opt}' }), row: { sub: L('row.chosen', { opt: '{opt}' }), tone: 'live', time: L('home.now') } },
          { after: 3600, status: 'done', line: L('bot.switched', { opt: '{opt}' }), row: { sub: L('row.chosen', { opt: '{opt}' }), tone: 'muted', time: L('home.now') } },
        ],
      },
    }),
    need({
      id: 'bank', bot: 'financas', kind: 'command', group: 'today', ago: L('need.ago.2h'), row: 'tax',
      where: L('need.bank.where'), title: L('need.bank.title'), detail: L('need.bank.detail'), why: L('need.bank.why'),
      outcome: {
        approved: [
          { after: 0, status: 'working', line: L('bot.reading'), row: { sub: L('row.matching'), tone: 'live', time: L('home.now') } },
          { after: 3600, status: 'done', line: L('bot.readDone'), row: { sub: L('row.docs').replace('8 of 11', '11 of 11').replace('8 de 11', '11 de 11'), tone: 'muted', time: L('home.now') } },
        ],
        declined: [],
        answered: [],
      },
    }),
    need({
      id: 'health', bot: 'saude', kind: 'failed', group: 'earlier', ago: L('need.ago.sun'),
      where: L('routine.health'), title: L('need.health.title'), detail: L('need.health.detail'),
      outcome: {
        approved: [
          { after: 0, status: 'working', line: L('bot.retrying') },
          { after: 3400, status: 'done', line: L('bot.retried') },
          { after: 3200, status: 'asleep', line: L('bot.asleep') },
        ],
        declined: [],
        answered: [],
      },
    }),
    need({
      id: 'papers', bot: 'pesquisa', kind: 'question', group: 'earlier', ago: L('need.ago.sat'),
      where: L('row.rag'), title: L('need.papers.title'), detail: L('need.papers.detail'),
      options: [L('need.opt.yes'), L('need.opt.no')],
      outcome: {
        approved: [],
        declined: [],
        answered: [
          { after: 0, status: 'working', line: L('bot.adding', { opt: '{opt}' }) },
          { after: 3400, status: 'done', line: L('bot.summary') },
        ],
      },
    }),
  ];

  const rows: HomeRow[] = [
    { id: 'prod', bot: 'atlas', title: L('row.prod'), sub: L('row.wantsCommand'), tone: 'ask', time: L('home.now'), inline: false, need: 'prod' },
    { id: 'compare', bot: 'atlas', title: L('row.compare'), sub: L('row.checking'), tone: 'live', time: '', inline: false },
    { id: 'login', bot: 'dev', title: L('row.login'), sub: L('row.session'), tone: 'ask', time: '1:02 PM', inline: false, need: 'session' },
    { id: 'tax', bot: 'financas', title: L('row.tax'), sub: L('row.docs'), tone: 'muted', time: L('home.yesterday'), inline: false, need: 'bank' },
  ];

  const routines: Routine[] = [
    { id: 'brief', title: L('routine.brief'), bot: 'atlas', every: L('routines.every.brief'), note: L('routines.note.brief'), state: 'schedule', on: true, group: 'daily', time: L('routine.time.brief'), glyph: 'done' },
    { id: 'inbox', title: L('routine.inbox'), bot: 'atlas', every: L('routines.every.inbox'), note: L('routines.note.inboxLater'), state: 'schedule', on: true, group: 'daily', time: L('routine.in', { n: 38 }), glyph: 'next' },
    { id: 'backups', title: L('routine.backups'), bot: 'dev', every: L('routines.every.backups'), note: L('routines.note.backups'), state: 'failed', on: true, group: 'daily', time: L('routine.time.backups'), glyph: 'failed' },
    { id: 'health', title: L('routine.health'), bot: 'saude', every: L('routines.every.health'), note: L('routines.note.health'), state: 'needs', on: true, group: 'weekly', time: '', glyph: 'later' },
    { id: 'bills', title: L('routine.bills'), bot: 'financas', every: L('routines.every.bills'), note: L('routines.note.bills'), state: 'schedule', on: true, group: 'weekly', time: '', glyph: 'later' },
    { id: 'price', title: L('routine.price'), bot: 'atlas', every: '', note: '', state: 'schedule', on: true, group: 'daily', time: L('routine.time.price'), glyph: 'later' },
    { id: 'papers', title: L('routine.papers'), bot: 'pesquisa', every: L('routines.every.papers'), note: L('routines.note.papers'), state: 'paused', on: false, group: 'events', time: '', glyph: 'later' },
  ];

  const bots: Record<string, HomeBot> = {
    atlas: { status: 'working', line: L('bot.comparing'), unread: 0 },
    dev: { status: 'waiting', line: L('bot.waits'), unread: 0 },
    financas: { status: 'ready', line: L('bot.ready3'), unread: 0 },
    pesquisa: { status: 'working', line: L('bot.reading12'), unread: 2 },
    saude: { status: 'asleep', line: L('bot.asleep'), unread: 0 },
  };

  const chats: Record<string, Msg[]> = {};
  botOrder.forEach((id, i) => {
    chats[id] = [oldMsg(i, id, L(`chat.seed.${id}`))];
  });

  return {
    ...baseState<HomeEv>(instant),
    bots,
    needs,
    rows,
    routines,
    stat: { minutes: '38 min', label: 'minutes' },
    chats,
    view: 'home',
    chatBot: 'atlas',
    composerBot: 'atlas',
    draft: '',
    seq: 10,
    pop: 0,
    chatsOpen: 14,
  };
}

function stepOf(s: HomeState, n: Need, how: How, i: number, opt: string | undefined): HomeState {
  const step = n.outcome[how][i];
  if (!step) return s;
  const fill = (v: string) => (opt ? v.split('{opt}').join(opt) : v);
  let next = s;
  if (step.status || step.line) {
    const b = s.bots[n.bot]!;
    next = {
      ...next,
      bots: { ...next.bots, [n.bot]: { ...b, status: step.status ?? b.status, line: step.line ? fill(step.line) : b.line } },
    };
  }
  if (step.row && n.row) {
    next = {
      ...next,
      rows: next.rows.map((r) =>
        r.id === n.row ? { ...r, sub: fill(step.row!.sub), tone: step.row!.tone, time: step.row!.time ?? r.time, inline: false } : r,
      ),
    };
  }
  const after = n.outcome[how][i + 1];
  if (after) next = enqueue(next, after.after, { t: 'step', id: n.id, how, n: i + 1, opt });
  return next;
}

function reduce(s: HomeState, ev: HomeEv, t: T): HomeState {
  switch (ev.t) {
    case 'bot': {
      const b = s.bots[ev.id];
      if (!b) return s;
      return { ...s, bots: { ...s.bots, [ev.id]: { status: ev.status ?? b.status, line: ev.line ?? b.line, unread: ev.unread ?? b.unread } } };
    }
    case 'row':
      return {
        ...s,
        rows: s.rows.map((r) =>
          r.id === ev.id
            ? { ...r, sub: ev.sub ?? r.sub, tone: ev.tone ?? r.tone, time: ev.time ?? r.time, inline: ev.inline ?? r.inline, title: ev.title ?? r.title, fresh: false }
            : r,
        ),
      };
    case 'rowAdd': {
      const rows = [{ ...ev.row, inline: false, fresh: true }, ...s.rows.map((r) => ({ ...r, fresh: false }))].slice(0, 4);
      return { ...s, rows };
    }
    case 'routine':
      return {
        ...s,
        routines: s.routines.map((r) =>
          r.id === ev.id
            ? { ...r, state: ev.state ?? r.state, glyph: ev.glyph ?? r.glyph, note: ev.note ?? r.note, time: ev.time ?? r.time }
            : r,
        ),
      };
    case 'stat':
      return { ...s, stat: { minutes: ev.minutes, label: ev.label }, pop: s.pop + 1 };
    case 'resolve': {
      const n = s.needs.find((x) => x.id === ev.id);
      if (!n || n.state !== 'pending') return s;
      let next: HomeState = {
        ...s,
        needs: s.needs.map((x) => (x.id === ev.id ? { ...x, state: ev.how, chosen: ev.opt } : x)),
        rows: s.rows.map((r) => (r.need === ev.id ? { ...r, inline: false } : r)),
        pop: s.pop + 1,
        nonce: s.nonce + 1,
      };
      // The bot picks the work back up: first step now, the rest queued.
      next = stepOf(next, n, ev.how, 0, ev.opt);
      // A waiting bot with nothing else pending stops waiting.
      const b = next.bots[n.bot]!;
      if (b.status === 'waiting' && !n.outcome[ev.how].length) {
        next = { ...next, bots: { ...next.bots, [n.bot]: { ...b, status: 'ready', line: t('bot.ready') } } };
      }
      return next;
    }
    case 'step': {
      const n = s.needs.find((x) => x.id === ev.id);
      return n ? stepOf(s, n, ev.how, ev.n, ev.opt) : s;
    }
    case 'view':
      return { ...s, view: ev.view, chatBot: ev.bot ?? s.chatBot, nonce: s.nonce + 1 };
    case 'draft':
      return { ...s, draft: ev.text };
    case 'pick': {
      const i = botOrder.indexOf(s.composerBot as (typeof botOrder)[number]);
      return { ...s, composerBot: botOrder[(i + 1) % botOrder.length]!, nonce: s.nonce + 1 };
    }
    case 'toggle':
      return { ...s, routines: s.routines.map((r) => (r.id === ev.id ? { ...r, on: !r.on, state: !r.on && r.state === 'paused' ? 'schedule' : r.state } : r)) };
    case 'send': {
      const text = ev.text.trim();
      if (!text) return s;
      const bot = ev.bot ?? mentioned(text, Object.values(appBots)) ?? s.composerBot;
      const seq = s.seq + 1;
      const mine = makeMsg(s, seq, 'you', text, 0, 0);
      const history = s.chats[bot] ?? [];
      const next: HomeState = {
        ...s,
        seq,
        view: 'chat',
        chatBot: bot,
        draft: '',
        composerBot: bot,
        nonce: s.nonce + 1,
        chats: { ...s.chats, [bot]: [...history, mine.msg] },
        liveUntil: mine.liveUntil,
      };
      const reply = pickReply(appBots[bot]!, s.bots[bot]!.line, text, t);
      return enqueue(next, 650, { t: 'reply', bot, text: reply });
    }
    case 'reply': {
      const seq = s.seq + 1;
      const m = makeMsg(s, seq, ev.bot, ev.text, 650, 40);
      return { ...s, seq, chats: { ...s.chats, [ev.bot]: [...(s.chats[ev.bot] ?? []), m.msg] }, liveUntil: m.liveUntil };
    }
  }
}

export const homeModel: Model<HomeState, HomeEv> = { init: initial, reduce };
