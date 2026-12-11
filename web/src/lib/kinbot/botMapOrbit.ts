// Where the bots of a crew with no sections stand: the first in the middle, the others spread evenly on one ring around it.
// Pure, so it can be checked without a browser.
export type OrbitPlace = { x: number; y: number };

/** Room for a bot and its name at the edge of the stage. */
const EDGE = { x: 96, top: 74, bottom: 118 };

export function botMapOrbit(count: number, { w, h }: { w: number; h: number }) {
  const rx = Math.max(150, Math.min(w / 2 - EDGE.x, 330));
  const ry = Math.max(120, Math.min((h - EDGE.top - EDGE.bottom) / 2, 210));
  const center = { x: Math.round(w / 2), y: Math.round((h - EDGE.bottom + EDGE.top) / 2) };
  const around = Math.max(0, count - 1);
  const places: OrbitPlace[] = count > 0 ? [center] : [];
  for (let index = 0; index < around; index++) {
    // The gap between the first and the last is at the bottom, under the middle one's name.
    const angle = ((90 + (360 / around) * (index + 0.5)) * Math.PI) / 180;
    places.push({
      x: Math.round(center.x + rx * Math.cos(angle)),
      // Two would stand on the middle one's own line: they go a little below it, on the ring.
      y: Math.round(center.y + ry * (around === 2 ? 0.34 : Math.sin(angle))),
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
