import type { ConnectEv } from './model/connect';
import type { T, Timed } from './types';

/**
 * The scripts: what happens, and when. Plain data, no logic. `at` is simulated milliseconds since the scene
 * started; every string comes from copy.ts through `t`, so the same script plays in both locales.
 * The state at t = 0 is the Pencil board; the state at the end is a composed, finished frame.
 */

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
