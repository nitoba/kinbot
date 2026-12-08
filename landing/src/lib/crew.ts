export type Shape = 'sphere' | 'squircle' | 'hex' | 'drop' | 'tablet';
export type Mood =
  | 'idle'
  | 'working'
  | 'thinking'
  | 'waiting'
  | 'happy'
  | 'failed'
  | 'sleeping'
  | 'excited'
  | 'confused'
  | 'drowsy'
  | 'curious';

// The bots' own palette (green, blue, orange, magenta, violet): the same fills scripts/render-faces.mjs paints.
export const shapeColor: Record<Shape, string> = {
  sphere: '#00c972',
  squircle: '#1084fe',
  hex: '#ff6700',
  drop: '#ff309b',
  tablet: '#9159fe',
};

export const shapeLabel: Record<Shape, string> = {
  sphere: 'Sphere',
  squircle: 'Squircle',
  hex: 'Hex',
  drop: 'Drop',
  tablet: 'Tablet',
};

// Faces are SVG drawn by the app's own character engine (bun scripts/render-faces.mjs): sharp at any size and pixel ratio.
export function face(mood: Mood | string, shape: Shape): string {
  return `/assets/faces/${mood}-${shape}.svg`;
}

export function kinbotFace(
  mood: 'celebrate' | 'sleeping' | 'curious' | 'happy' | 'oops' | 'wink' | 'surprised' | 'thinking' | 'idle' | 'sad',
): string {
  return `/assets/faces/kinbot-${mood}.png`;
}

export type StatusTone = 'working' | 'waiting' | 'done' | 'failed';

export const statusTone: Record<StatusTone, string> = {
  working: 'var(--accent)',
  waiting: 'var(--warn)',
  done: 'var(--green)',
  failed: 'var(--danger)',
};

export interface HeroMember {
  id: 'atlas' | 'lia' | 'dev' | 'nina';
  shape: Shape;
  mood: Mood;
  tone: StatusTone;
  size: number;
  lean: number;
}

export const heroCrew: HeroMember[] = [
  { id: 'atlas', shape: 'hex', mood: 'working', tone: 'working', size: 190, lean: 1 },
  { id: 'lia', shape: 'drop', mood: 'waiting', tone: 'waiting', size: 190, lean: -1 },
  { id: 'dev', shape: 'sphere', mood: 'happy', tone: 'done', size: 190, lean: 1 },
  { id: 'nina', shape: 'tablet', mood: 'failed', tone: 'failed', size: 190, lean: -1 },
];

// The four in the hero, plus Porcelana in the middle.
export const heroOrder: Array<'atlas' | 'lia' | 'porcelana' | 'dev' | 'nina'> = [
  'atlas',
  'lia',
  'porcelana',
  'dev',
  'nina',
];
