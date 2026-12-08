import type { BotDef, Shape } from './types';

/** The two crews the page uses: the app's own (section 04) and the day's crew (hero, beats). */
export const appBots: Record<string, BotDef> = {
  atlas: { id: 'atlas', name: 'Atlas', shape: 'sphere' },
  dev: { id: 'dev', name: 'Dev', shape: 'squircle' },
  financas: { id: 'financas', name: 'Finanças', shape: 'hex' },
  pesquisa: { id: 'pesquisa', name: 'Pesquisa', shape: 'tablet' },
  saude: { id: 'saude', name: 'Saúde', shape: 'drop' },
};

export const dayBots: Record<string, BotDef> = {
  atlas: { id: 'atlas', name: 'Atlas', shape: 'hex' },
  nina: { id: 'nina', name: 'Nina', shape: 'tablet' },
  dev: { id: 'dev', name: 'Dev', shape: 'sphere' },
};

/** Body colours: a base and the lit tint the radial gradient starts from. Same values the Pencil boards use. */
export const shapeTint: Record<Shape, { base: string; lit: string }> = {
  sphere: { base: '#00c972', lit: '#8af7c6' },
  squircle: { base: '#1084fe', lit: '#93cbff' },
  hex: { base: '#ff6700', lit: '#ffb27e' },
  tablet: { base: '#9159fe', lit: '#c9b1ff' },
  drop: { base: '#ff309b', lit: '#ff9fd1' },
};
