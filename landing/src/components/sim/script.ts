import type { HomeEv } from './model/home';
import type { ConnectEv } from './model/connect';
import type { RoomEv } from './model/room';
import type { T, Timed } from './types';

/**
 * The scripts: what happens, and when. Plain data, no logic. `at` is simulated milliseconds since the scene
 * started; every string comes from copy.ts through `t`, so the same script plays in both locales.
 * The state at t = 0 is the Pencil board; the state at the end is a composed, finished frame.
 */

export const HOME_DURATION = 30000;

export function homeScript(t: T): Timed<HomeEv>[] {
  return [
    // Atlas keeps comparing; the Production server row grows its Approve / Not now buttons.
    { at: 2200, ev: { t: 'row', id: 'compare', sub: t('row.comparing2') } },
    { at: 3400, ev: { t: 'row', id: 'prod', inline: true } },
    // Pesquisa reads on, finishes, and the summary lands at the top of "Continue where you left off".
    { at: 4800, ev: { t: 'bot', id: 'pesquisa', line: t('bot.reading7') } },
    { at: 6600, ev: { t: 'bot', id: 'atlas', line: t('bot.comparing2') } },
    { at: 9000, ev: { t: 'bot', id: 'pesquisa', status: 'done', line: t('bot.summary'), unread: 3 } },
    { at: 9400, ev: { t: 'rowAdd', row: { id: 'rag', bot: 'pesquisa', title: t('row.rag'), sub: t('row.summary'), tone: 'live', time: t('home.now') } } },
    // The inbox sweep gets close.
    { at: 11000, ev: { t: 'stat', minutes: '12 min', label: 'minutes' } },
    { at: 11000, ev: { t: 'routine', id: 'inbox', time: t('routine.in', { n: 12 }) } },
    { at: 12500, ev: { t: 'row', id: 'compare', sub: t('row.found4'), tone: 'muted' } },
    { at: 14000, ev: { t: 'stat', minutes: '4 min', label: 'minutes' } },
    { at: 14000, ev: { t: 'routine', id: 'inbox', time: t('routine.in', { n: 4 }) } },
    // Finanças picks up a small job.
    { at: 14500, ev: { t: 'bot', id: 'financas', status: 'working', line: t('bot.matching') } },
    { at: 17000, ev: { t: 'bot', id: 'atlas', line: t('bot.writing') } },
    { at: 18200, ev: { t: 'bot', id: 'financas', status: 'ready', line: t('bot.ready3') } },
    // Atlas runs the routine.
    { at: 19000, ev: { t: 'stat', minutes: t('home.stat.nowValue'), label: 'running' } },
    { at: 19000, ev: { t: 'routine', id: 'inbox', state: 'running', glyph: 'running', note: t('routines.note.inbox'), time: t('routine.running') } },
    { at: 19000, ev: { t: 'bot', id: 'atlas', line: t('bot.sweeping') } },
    { at: 22500, ev: { t: 'routine', id: 'inbox', state: 'schedule', glyph: 'done', note: t('routines.note.inboxDone'), time: t('routine.doneAt') } },
    { at: 22500, ev: { t: 'routine', id: 'price', glyph: 'next', time: t('routine.in2h') } },
    { at: 22500, ev: { t: 'stat', minutes: '2 h 10 min', label: 'next' } },
    { at: 22700, ev: { t: 'bot', id: 'atlas', line: t('bot.writing') } },
  ];
}

export const ROOM_DURATION = 27200;


export function roomScript(t: T): Timed<RoomEv>[] {
  return [
    // Atlas takes flights.
    { at: 500, ev: { t: 'bot', id: 'atlas', status: 'thinking', line: t('room.status.thinking') } },
    { at: 1100, ev: { t: 'say', who: 'atlas', text: t('room.a1'), typing: 900 } },
    { at: 1700, ev: { t: 'bot', id: 'atlas', status: 'working', line: t('room.status.flights') } },
    { at: 3100, ev: { t: 'tool', who: 'atlas', id: 'flights', label: t('room.tool.flights') } },
    // Nina takes hotels at the same time.
    { at: 3600, ev: { t: 'say', who: 'nina', text: t('room.n1'), typing: 700 } },
    { at: 4000, ev: { t: 'bot', id: 'nina', status: 'working', line: t('room.status.hotels') } },
    { at: 5000, ev: { t: 'tool', who: 'nina', id: 'hotels', label: t('room.tool.hotels') } },
    { at: 6000, ev: { t: 'toolDone', id: 'flights', done: t('room.tool.flightsDone') } },
    // Atlas hands the flights to Dev.
    { at: 6900, ev: { t: 'say', who: 'atlas', text: t('room.a2'), typing: 600 } },
    { at: 7000, ev: { t: 'handoff', from: 'atlas', to: 'dev' } },
    { at: 7100, ev: { t: 'plan', key: 'flight', value: `${t('room.plan.flightV')} · $612` } },
    { at: 7300, ev: { t: 'bot', id: 'atlas', status: 'done', line: t('room.status.done') } },
    { at: 7300, ev: { t: 'bot', id: 'dev', status: 'thinking', line: t('room.status.thinking') } },
    { at: 8400, ev: { t: 'toolDone', id: 'hotels', done: t('room.tool.hotelsDone') } },
    // Nina hands the hotel to Dev.
    { at: 9300, ev: { t: 'say', who: 'nina', text: t('room.n2'), typing: 600 } },
    { at: 9400, ev: { t: 'handoff', from: 'nina', to: 'dev' } },
    { at: 9500, ev: { t: 'plan', key: 'stay', value: t('room.plan.stayV') } },
    { at: 9700, ev: { t: 'bot', id: 'nina', status: 'done', line: t('room.status.done') } },
    // Dev builds the plan.
    { at: 11200, ev: { t: 'say', who: 'dev', text: t('room.d1'), typing: 700 } },
    { at: 11500, ev: { t: 'bot', id: 'dev', status: 'working', line: t('room.status.plan') } },
    { at: 12600, ev: { t: 'tool', who: 'dev', id: 'plan', label: t('room.tool.plan') } },
    { at: 15600, ev: { t: 'toolDone', id: 'plan', done: t('room.tool.planDone') } },
    { at: 15700, ev: { t: 'plan', key: 'days', value: t('room.plan.daysV') } },
    { at: 16100, ev: { t: 'plan', key: 'total', value: t('room.plan.total') } },
    // Dev double-checks with both.
    { at: 16800, ev: { t: 'say', who: 'dev', text: t('room.d2'), typing: 700 } },
    { at: 16900, ev: { t: 'handoff', from: 'dev', to: 'atlas' } },
    { at: 17100, ev: { t: 'handoff', from: 'dev', to: 'nina' } },
    { at: 17200, ev: { t: 'bot', id: 'atlas', status: 'working', line: t('room.status.flights') } },
    { at: 17300, ev: { t: 'bot', id: 'nina', status: 'working', line: t('room.status.hotels') } },
    { at: 19100, ev: { t: 'say', who: 'atlas', text: t('room.a3'), typing: 500 } },
    { at: 19300, ev: { t: 'handoff', from: 'atlas', to: 'dev' } },
    { at: 19800, ev: { t: 'bot', id: 'atlas', status: 'done', line: t('room.status.done') } },
    { at: 20400, ev: { t: 'say', who: 'nina', text: t('room.n3'), typing: 500 } },
    { at: 20600, ev: { t: 'handoff', from: 'nina', to: 'dev' } },
    { at: 21100, ev: { t: 'bot', id: 'nina', status: 'done', line: t('room.status.done') } },
    // Dev asks before it reserves anything.
    { at: 22000, ev: { t: 'say', who: 'dev', text: t('room.d3'), typing: 800 } },
    { at: 24900, ev: { t: 'ask' } },
    { at: 25000, ev: { t: 'bot', id: 'dev', status: 'waiting', line: t('room.status.waiting') } },
  ];
}

export const CONNECT_DURATION = 19000;


export function connectScript(t: T): Timed<ConnectEv>[] {
  return [
    // Porcelana looks around: every row checks, then each one answers.
    { at: 1500, ev: { t: 'prov', id: 'claude', status: 'connected' } },
    { at: 1500, ev: { t: 'say', a: t('cn.b.claude'), b: t('cn.b.claude2'), host: 'celebrate' } },
    { at: 1500, ev: { t: 'cheer' } },
    { at: 1900, ev: { t: 'prov', id: 'chatgpt', status: 'needs' } },
    { at: 2200, ev: { t: 'prov', id: 'gemini', status: 'install' } },
    { at: 2500, ev: { t: 'prov', id: 'cursor', status: 'install' } },
    { at: 2800, ev: { t: 'prov', id: 'opencode', status: 'install' } },
    // ChatGPT: Porcelana asks for a sign-in, the (scripted) cursor presses the button.
    { at: 5200, ev: { t: 'say', a: t('cn.b.signin'), b: t('cn.b.signin2'), host: 'curious' } },
    { at: 7000, ev: { t: 'press', id: 'chatgpt' } },
    { at: 7250, ev: { t: 'press', id: null } },
    { at: 7300, ev: { t: 'busy', id: 'chatgpt', ms: 2600 } },
    // Gemini installs with a progress bar.
    { at: 12000, ev: { t: 'press', id: 'gemini' } },
    { at: 12250, ev: { t: 'press', id: null } },
    { at: 12300, ev: { t: 'busy', id: 'gemini', ms: 3800 } },
    // Three accounts in: Continue is ready and pulses. The visitor takes it from here.
    { at: 18400, ev: { t: 'pulse', on: true } },
  ];
}
