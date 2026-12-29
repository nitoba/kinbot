// The beat of what moves for as long as a bot works: the faces' sway, the light round the composer, its glow, the words with a
// light over them, the dots of a badge. Each of these alone has the browser compose the whole window again at every step it
// takes, and each used to step at its own moment, so together they kept the graphics card busy on every refresh. Here they all
// step at the same moments, BEAT_MS apart, so a room full of them costs what one costs. Their CSS says the movement, smooth;
// this only says when it is looked at. Nobody looks at a window behind another: there they wait.

/** Fifteen a second: every fourth refresh of a common screen. */
export const BEAT_MS = 1000 / 15;

/** What keeps the beat, by its @keyframes, and how many beats each of its steps lasts. */
const EVERY: Readonly<Record<string, number>> = {
  "kin-cmp-round": 1,
  "kin-cmp-aura": 2,
  "kin-peek-bob": 1,
  "kin-face-rock": 1,
  "kin-face-bob": 1,
  "kin-face-breathe": 3, // a fraction of a pixel
  "kin-badge-dot": 2,
  "kin-logo-blink": 1,
  "kin-ht-turn": 1,
  "kin-hc-sweep": 1,
  "tw-shimmer-translate": 1,
  shimmer: 1,
};
/** A lap this short has too few beats in it to be seen moving, and doesn't last: a pose passing by. */
const SHORT_MS = 1000;

/** The next beat after `at`, for what is drawn by hand. `beats` may be a half. */
export const nextBeat = (at: number, beats = 1) => {
  const step = BEAT_MS * beats;
  return (Math.floor(at / step + 0.01) + 1) * step;
};

/** Puts an animation on the beat, wherever it is in its lap. */
function keep(animation: CSSAnimation) {
  const { effect } = animation;
  const timing = effect?.getComputedTiming();
  const lap = Number(timing?.duration);
  if (!effect || !(lap >= SHORT_MS)) return;
  const step = BEAT_MS * EVERY[animation.animationName];
  const steps = Math.round(lap / step);
  effect.updateTiming({ duration: steps * step, easing: `steps(${steps})` });
  const started = Number(animation.startTime ?? animation.timeline?.currentTime);
  // Its laps begin after its delay, and that is what has to fall on a beat.
  animation.startTime = started - ((started + Number(timing?.delay)) % step);
}

const kept = (animation: Animation): animation is CSSAnimation =>
  "animationName" in animation && String(animation.animationName) in EVERY;

export function keepBeat() {
  if (typeof document.getAnimations !== "function") return;
  let away = false;
  document.addEventListener(
    "animationstart",
    (event) => {
      if (!(event.animationName in EVERY) || !(event.target instanceof Element)) return;
      for (const animation of event.target.getAnimations({ subtree: true })) {
        const { effect } = animation;
        if (!kept(animation) || animation.animationName !== event.animationName) continue;
        if (!(effect instanceof KeyframeEffect) || effect.target !== event.target) continue;
        if ((effect.pseudoElement ?? "") !== event.pseudoElement) continue;
        keep(animation);
        if (away) animation.pause();
      }
    },
    true,
  );
  const look = () => {
    // Focus that went into a frame of this page is still on this page.
    const next = !document.hasFocus();
    if (next === away) return;
    away = next;
    for (const animation of document.getAnimations()) {
      if (!kept(animation)) continue;
      if (away) animation.pause();
      else {
        const at = Number(animation.currentTime);
        animation.startTime = Number(animation.timeline?.currentTime) - at;
        keep(animation);
      }
    }
  };
  window.addEventListener("focus", look);
  window.addEventListener("blur", () => setTimeout(look));
  // Coming back by a click inside a frame gives this window no focus event.
  document.addEventListener("pointermove", () => away && look(), { passive: true });
  look();
}
