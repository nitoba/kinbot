import type { BaseState } from '../types';

export function baseState<E>(instant: boolean): BaseState<E> {
  return { now: 0, queue: [], instant, liveUntil: 0, nonce: 0 };
}
