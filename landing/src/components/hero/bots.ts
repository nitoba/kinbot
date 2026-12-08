import type { Shape } from '../../lib/crew';

export type BotId = 'atlas' | 'lia' | 'dev' | 'nina';
export type CrewId = BotId | 'porcelana';
export type Override = 'surprised' | 'suspicious' | 'drowsy';

export interface Spot {
  l: string;
  t: string;
  w?: string;
}

/** A bot's box on the stage: where it stands and how wide it is. */
export type Placed = Required<Spot>;

export interface BotConfig {
  id: BotId;
  name: string;
  shape: Shape;
  mood: 'working' | 'waiting' | 'happy' | 'failed';
  dot: string;
  /** Order of the load-in pop, 80 ms apart. Porcelana is 0, the host goes first. */
  n: number;
  /** The bot's own colour, for the floor ripple under it. */
  tone: string;
  /** Where the feet are inside the bot box, as a share of its height (the scale origin). */
  feet: string;
  /** Silhouette while the render loads, as a share of the bot box. */
  sil: { w: string; h: string; r: string };
  desk: Placed;
  deskPill: Spot;
  phone: Placed;
}

// Coordinates are Pencil's, as a share of the stage: desktop stage 1200 x 288 (frame WXTrt), phone stage 390 x 200 (frame YqFde).
export const bots: BotConfig[] = [
  {
    id: 'atlas',
    name: 'Atlas',
    shape: 'hex',
    mood: 'working',
    dot: 'var(--green)',
    n: 3,
    tone: 'var(--orange)',
    feet: '88%',
    sil: { w: '62%', h: '56%', r: '24%' },
    desk: { l: '2.5%', t: '24.306%', w: '15.833%' },
    deskPill: { l: '0.25%', t: '25.694%' },
    phone: { l: '1.026%', t: '50%', w: '21.538%' },
  },
  {
    id: 'lia',
    name: 'Lia',
    shape: 'drop',
    mood: 'waiting',
    dot: 'var(--hero-yellow)',
    n: 1,
    tone: 'var(--magenta)',
    feet: '88%',
    sil: { w: '50%', h: '62%', r: '44%' },
    desk: { l: '19.167%', t: '24.306%', w: '15.833%' },
    deskPill: { l: '21.833%', t: '10.417%' },
    phone: { l: '18.462%', t: '42%', w: '21.538%' },
  },
  {
    id: 'dev',
    name: 'Dev',
    shape: 'sphere',
    mood: 'happy',
    dot: 'var(--green)',
    n: 2,
    tone: 'var(--green)',
    feet: '88%',
    sil: { w: '62%', h: '62%', r: '50%' },
    desk: { l: '65%', t: '24.306%', w: '15.833%' },
    deskPill: { l: '65.5%', t: '25.694%' },
    phone: { l: '61.538%', t: '42%', w: '21.538%' },
  },
  {
    id: 'nina',
    name: 'Nina',
    shape: 'tablet',
    mood: 'failed',
    dot: 'var(--hero-red)',
    n: 4,
    tone: 'var(--violet)',
    feet: '88%',
    sil: { w: '44%', h: '60%', r: '22%' },
    desk: { l: '82.5%', t: '24.306%', w: '15.833%' },
    deskPill: { l: '82.75%', t: '10.417%' },
    phone: { l: '78.462%', t: '50%', w: '21.538%' },
  },
];

export const PHONE_PILL: Spot = { l: '10.256%', t: '25%' };

/** What a bot hands to the hero loops: the node whose rect is the bot, its eyes, and its idle faces. */
export interface BotHandle {
  rect: HTMLElement | null;
  button: HTMLElement | null;
  eyes: HTMLElement | null;
  cur: { ex: number; ey: number; lean: number };
  blink: () => void;
  yawn: () => void;
  busy: () => boolean;
}
