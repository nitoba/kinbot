// Plays the character engine on the page, one clock for every face. A face that rests asks for nothing: its breathing
// and swaying are CSS on the whole drawing (foundations.css), which the compositor moves, and its next blink is a timer.
// Frames are asked for only while a drawing changes: a blink, a new pose, eyes on their way, or a state that acts
// something out. Nothing here asks for a frame to skip it: a timer waits for the next one that is due.
import {
  applyInk,
  avatarShape,
  BREATH,
  characterState,
  createCharacter,
  paintsEyes,
  type AvatarState,
} from "../lib/character";

export const FOLLOW_MIN_SIZE = 48;
const STILL_BELOW = 18;
const FPS = (frames: number) => 1000 / frames;
/** A frame is asked for this long before it is due, so it lands on the screen refresh nearest to it. */
const LEAD_MS = 4;
/** With more faces than this acting something out at once, they all move at the slowest pace, together. */
const CROWD = 6;
/** A sway that moves nothing by this many pixels can't be seen, and isn't worth a layer. */
const SEEN_PX = 0.2;
const VIEW_BOX = 251.4;
/** How many steps a sway takes in one lap (foundations.css). */
const STEPS = 32;

type Point = { x: number; y: number };
/** Something the eyes follow. It says when it moved; `read` is asked once a frame at most, before anything is written. */
export interface GazeSource {
  /** In the window's pixels; null leaves the eyes to the pointer. */
  read(): Point | null;
  subscribe(moved: () => void): () => void;
}

export interface AvatarProps {
  shape: string;
  fill: string;
  size: number;
  state: AvatarState;
  /** Where the eyes look instead of at the pointer. */
  gaze?: GazeSource;
  /** One held pose. */
  still?: boolean;
}

const players = new Set<AvatarPlayer>();
let raf = 0;
let timer = 0;
let started = false;
let reducedMotion = false;
let focused = true;
let crowded = false;
let pointer: Point | null = null;
let observer: IntersectionObserver | null = null;
const byElement = new WeakMap<Element, AvatarPlayer>();

function startGlobals() {
  if (started) return;
  started = true;
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion = media.matches;
  media.addEventListener("change", (e) => {
    reducedMotion = e.matches;
    for (const p of players) p.refresh();
    plan();
  });
  document.addEventListener("visibilitychange", () => {
    stop();
    plan();
  });
  window.addEventListener(
    "pointermove",
    (e) => {
      // a lifted finger would leave the eyes stuck on the last touch
      if (e.pointerType === "touch") return;
      look({ x: e.clientX, y: e.clientY });
    },
    { passive: true },
  );
  document.addEventListener("mouseout", (e) => {
    if (!e.relatedTarget) look(null);
  });
  window.addEventListener("focus", () => setFocused(true));
  window.addEventListener("blur", () => {
    look(null);
    // Focus that went into a frame of this page is still on this page.
    setTimeout(() => setFocused(document.hasFocus()));
  });
  focused = document.hasFocus();
  if ("IntersectionObserver" in window) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) byElement.get(entry.target)?.setVisible(entry.isIntersecting);
        plan();
      },
      { rootMargin: "48px" },
    );
  }
}

function setFocused(next: boolean) {
  if (focused === next) return;
  focused = next;
  for (const p of players) p.sway();
  plan();
}

function look(at: Point | null) {
  if (!at && !pointer) return;
  pointer = at;
  if (at && !focused && document.hasFocus()) setFocused(true);
  for (const p of players) if (p.followsPointer()) p.wake();
  plan();
}

function stop() {
  if (raf) cancelAnimationFrame(raf);
  clearTimeout(timer);
  raf = timer = 0;
}

/** Asks for the next frame anybody needs: now, later by a timer, or not at all. */
function plan() {
  if (raf) return; // that frame plans the next one
  clearTimeout(timer);
  timer = 0;
  if (document.hidden || reducedMotion) return;
  let due = Infinity;
  for (const p of players) due = Math.min(due, p.dueAt());
  if (due === Infinity) return;
  const wait = due - performance.now() - LEAD_MS;
  if (wait <= 1) raf = requestAnimationFrame(tick);
  else
    timer = window.setTimeout(() => {
      timer = 0;
      raf = requestAnimationFrame(tick);
    }, wait);
}

function tick(ms: number) {
  raf = 0;
  if (document.hidden) return;
  const due: AvatarPlayer[] = [];
  let acting = 0;
  for (const p of players) {
    if (p.acts()) acting++;
    if (p.isDue(ms)) due.push(p);
  }
  crowded = acting > CROWD;
  // Every read comes before the first write, so the page is laid out once at most.
  for (const p of due) p.measure();
  for (const p of due) p.draw(ms);
  plan();
}

export class AvatarPlayer {
  private character: ReturnType<typeof createCharacter>;
  private props: AvatarProps;
  /** Until the observer says otherwise, a moment after it is made. */
  private visible = true;
  private drawnAt = performance.now();
  /** Something changed while it rested: the next frame is its. */
  private woken = false;
  private held = false;
  /** The CSS sway it wears now. */
  private swaying = "";
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly svg: SVGSVGElement,
    props: AvatarProps,
  ) {
    startGlobals();
    this.props = props;
    this.character = createCharacter(svg, props);
    players.add(this);
    byElement.set(svg, this);
    observer?.observe(svg);
    this.watch();
    this.refresh();
    plan();
  }

  destroy() {
    players.delete(this);
    this.unsubscribe?.();
    observer?.unobserve(this.svg);
    byElement.delete(this.svg);
    this.character.destroy();
    this.svg.replaceChildren();
    if (!players.size) stop();
  }

  update(next: AvatarProps) {
    const prev = this.props;
    this.catchUp();
    this.props = next;
    if (prev.gaze !== next.gaze) this.watch();
    // Entering or leaving T3, or switching between cut-out and painted eyes, rebuilds the character.
    if (
      (prev.shape !== next.shape && (prev.shape === "t3" || next.shape === "t3")) ||
      (next.shape !== "t3" && paintsEyes(prev.fill) !== paintsEyes(next.fill))
    ) {
      this.rebuild();
    } else {
      this.character.setShape(avatarShape(next.shape));
      if (prev.fill !== next.fill && next.shape !== "t3") {
        this.character.setInk(next.fill);
        applyInk(this.svg, this.character, next.fill);
      }
      if (prev.size !== next.size) this.character.setSize(next.size);
      if (prev.state !== next.state) this.character.setState(characterState(next.state), { resetEyes: true });
    }
    this.refresh();
    this.woken = true;
    plan();
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.sway();
  }

  /** Whether it is acting something out in view, which keeps asking for frames. */
  acts() {
    return this.moves() && this.character.loops();
  }

  followsPointer() {
    return this.props.size >= FOLLOW_MIN_SIZE && this.moves();
  }

  /** What it looks at moved. */
  wake() {
    if (this.character.restsFor() > 0) this.woken = true;
  }

  dueAt() {
    if (!this.moves()) return Infinity;
    if (this.woken) return 0;
    const rest = this.character.restsFor();
    if (rest === 0) return this.drawnAt + this.interval();
    return focused ? this.drawnAt + rest * 1000 : Infinity;
  }

  /** Due by now, or so soon that it had better share this frame than ask for one of its own. */
  isDue(ms: number) {
    const early = this.character.restsFor() === 0 ? this.interval() / 2 : 0;
    return this.dueAt() <= ms + LEAD_MS + early;
  }

  measure() {
    const { gaze, size } = this.props;
    this.character.setGazeTarget(gaze?.read() ?? (size >= FOLLOW_MIN_SIZE ? pointer : null));
    this.character.measure();
  }

  draw(ms: number) {
    this.woken = false;
    const gap = Math.max(ms - this.drawnAt, 0);
    const resting = this.character.restsFor() > 0;
    // The clock went on while it rested. A drawing that was moving resumes instead of jumping ahead.
    const shown = Math.min(gap, resting ? FPS(60) : 90);
    if (resting) this.character.skip((gap - shown) / 1000);
    this.drawnAt = ms;
    this.character.step(shown / 1000);
    this.sway();
  }

  refresh() {
    if (this.isStill()) {
      this.character.holdFrame();
      this.held = true;
    } else if (this.held) this.rebuild(); // holdFrame freezes the engine; recreate it when motion is enabled again.
    this.sway();
  }

  /** Hands the breathing and swaying of a pose that holds over to CSS, or takes them back. Nobody watches: no sway. */
  sway() {
    const sway = this.moves() && focused ? this.character.sway() : null;
    const { style } = this.svg;
    if (!sway) {
      if (this.swaying) style.animation = "";
      this.swaying = "";
      return;
    }
    // One at a time, the one that moves the most: only an animation of `transform` runs off the main thread on an <svg>.
    const half = this.props.size / 2;
    const [move] = [
      {
        name: "kin-face-breathe",
        speed: BREATH.speed,
        pixels: BREATH.depth * sway.breathe * half,
        amount: BREATH.depth * sway.breathe,
      },
      {
        name: "kin-face-bob",
        speed: sway.bobSpeed,
        pixels: (sway.bob / VIEW_BOX) * this.props.size,
        amount: `${((sway.bob / VIEW_BOX) * 100).toFixed(2)}%`,
      },
      {
        name: "kin-face-rock",
        speed: sway.rockSpeed,
        pixels: ((sway.rock * Math.PI) / 180) * half,
        amount: `${sway.rock}deg`,
      },
    ].toSorted((one, other) => other.pixels - one.pixels);
    const name = move.pixels >= SEEN_PX ? move.name : "";
    if (this.swaying !== name) {
      this.swaying = name;
      const lap = 1000 / move.speed;
      const now = Number(document.timeline?.currentTime ?? performance.now());
      // It starts where the engine's own clock is, give or take a step: every face takes its steps at the same moments,
      // so a page of them is composed a few times a second and not once per face.
      const at = (sway.time * 1000 + performance.now() - this.drawnAt) % lap;
      const step = lap / STEPS;
      const delay = at + ((((now - at) % step) + step) % step);
      style.animation = name && `${name} ${lap.toFixed(1)}ms ${(-delay).toFixed(1)}ms infinite`;
      style.setProperty("--sway", String(move.amount));
    }
  }

  private watch() {
    this.unsubscribe?.();
    this.unsubscribe = this.props.gaze?.subscribe(() => {
      if (!this.moves()) return;
      this.wake();
      plan();
    });
  }

  private rebuild() {
    this.character.destroy();
    this.character = createCharacter(this.svg, this.props);
    this.held = false;
  }

  /** Brings a resting engine's clock to now, before what it shows changes. */
  private catchUp() {
    if (this.character.restsFor() === 0) return;
    const now = performance.now();
    this.character.skip(Math.max(now - this.drawnAt, 0) / 1000);
    this.drawnAt = now;
  }

  private moves() {
    return this.visible && !this.isStill();
  }

  private isStill() {
    return reducedMotion || !!this.props.still || this.props.size < STILL_BELOW;
  }

  /** The pace of a face that moves: smooth for a change of pose, calmer for one that acts something out for long. */
  private interval() {
    const { size } = this.props;
    if (this.character.loops()) {
      if (crowded || !focused || size < 28) return FPS(12);
      return FPS(size >= FOLLOW_MIN_SIZE ? 30 : 20);
    }
    return FPS(size >= FOLLOW_MIN_SIZE ? 60 : size >= 28 ? 30 : 12);
  }
}
