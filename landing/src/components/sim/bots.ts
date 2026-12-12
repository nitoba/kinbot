import type { Shape } from './types';

/** Body colours: a base and the lit tint the radial gradient starts from. Same values the Pencil boards use. */
export const shapeTint: Record<Shape, { base: string; lit: string }> = {
  sphere: { base: '#00c972', lit: '#8af7c6' },
  squircle: { base: '#1084fe', lit: '#93cbff' },
  hex: { base: '#ff6700', lit: '#ffb27e' },
  tablet: { base: '#9159fe', lit: '#c9b1ff' },
  drop: { base: '#ff309b', lit: '#ff9fd1' },
};
