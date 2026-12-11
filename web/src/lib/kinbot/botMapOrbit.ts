// Where the bots of a crew with no sections stand: the first in the middle, the others spread evenly on one ring around it.
// Pure, so it can be checked without a browser.
export type OrbitPlace = { x: number; y: number };

/** Room for a bot and its name at the edge of the stage. */
const EDGE = { x: 104, top: 84, bottom: 132 };

export function botMapOrbit(count: number, { w, h }: { w: number; h: number }) {
  // A narrow stage (a small window) is taller than wide: the ring follows it, and the names have room one under the other.
  const tall = w < 620;
  const rx = Math.max(96, Math.min(w / 2 - (tall ? 78 : EDGE.x), 330));
  const around = Math.max(0, count - 1);
  // Two on a narrow stage both stand below the middle one, so it goes up and leaves them the room.
  const lift = tall && around === 2 ? 56 : 0;
  const ry = Math.max(120, Math.min((h - EDGE.top - EDGE.bottom) / 2, tall ? 230 : 210)) + (lift && 44);
  const center = { x: Math.round(w / 2), y: Math.round((h - EDGE.bottom + EDGE.top) / 2) - lift };
  const places: OrbitPlace[] = count > 0 ? [center] : [];
  for (let index = 0; index < around; index++) {
    // The gap between the first and the last is at the bottom, under the middle one's name.
    // Two would stand on the middle one's own line: they go a little below it.
    const degrees = around === 2 ? (tall ? [128, 52] : [160, 20])[index]! : 90 + (360 / around) * (index + 0.5);
    const angle = (degrees * Math.PI) / 180;
    places.push({
      x: Math.round(center.x + rx * Math.cos(angle)),
      y: Math.round(center.y + ry * Math.sin(angle)),
    });
  }
  return {
    center,
    /** From the middle out; the bots stand on the last one. */
    rings: [
      { rx: Math.round(rx * 0.56), ry: Math.round(ry * 0.56) },
      { rx, ry },
      { rx: Math.round(rx * 1.5), ry: Math.round(ry * 1.5) },
    ],
    places,
  };
}
