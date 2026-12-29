// Where the caret of a text field is on the screen, for the bot that looks at it. A field doesn't say, so a hidden copy of
// its text is laid out. The caret only moves when someone types, selects or scrolls the field: that is when it is worked
// out again, once a frame at most, when a face asks. In between, asking costs nothing.
import type { GazeSource } from "../../components/avatarPlayer";

type Point = { x: number; y: number };

const COPIED = ["font", "letterSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;
/** Past this, laying the text out on every key costs more than a look is worth: the eyes go to the middle. */
const LONG = 4000;

/** The eyes on the caret of `field` while it has the focus. The faces behind one composer share it. */
export function caretGaze(field: () => HTMLTextAreaElement | null): GazeSource {
  const faces = new Set<() => void>();
  let stop: (() => void) | undefined;
  let point: Point | null = null;
  let moved = true;
  let box: DOMRect | null = null;
  let styled = false;
  let copy: HTMLDivElement | null = null;
  let caret: HTMLSpanElement | null = null;

  const tell = () => {
    moved = true;
    for (const face of faces) face();
  };
  const place = () => {
    box = null;
    if (document.activeElement === field()) tell();
  };

  const measure = (el: HTMLTextAreaElement): Point => {
    const at = el.selectionEnd;
    box ??= el.getBoundingClientRect();
    if (at > LONG) return { x: box.left + box.width / 2, y: box.top + box.height };
    const scrolled = el.scrollTop;
    const look = styled ? null : getComputedStyle(el);
    if (!copy || !caret) {
      copy = document.createElement("div");
      caret = document.createElement("span");
      copy.setAttribute("aria-hidden", "true");
      Object.assign(copy.style, {
        position: "fixed",
        visibility: "hidden",
        left: "0",
        top: "0",
        pointerEvents: "none",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        boxSizing: "border-box",
        contain: "layout style",
      });
      caret.textContent = "​";
      copy.append("", caret);
      document.body.append(copy);
    }
    if (look) for (const name of COPIED) copy.style[name] = look[name];
    styled = true;
    copy.style.width = `${box.width}px`;
    copy.firstChild!.nodeValue = el.value.slice(0, at);
    return {
      x: box.left + caret.offsetLeft,
      y: box.top + Math.min(caret.offsetTop + caret.offsetHeight / 2 - scrolled, box.height),
    };
  };

  const start = () => {
    const onInput = (event: Event) => {
      if (event.target === field()) tell();
    };
    const onSelection = () => {
      if (document.activeElement === field()) tell();
    };
    const onFocus = (event: Event) => {
      if (event.target !== field()) return;
      // It may have been restyled or moved since.
      styled = false;
      box = null;
      const el = field();
      if (el) sizes?.observe(el);
      tell();
    };
    const onScroll = (event: Event) => {
      const el = field();
      if (el && event.target === el) onSelection();
      else if (el && event.target instanceof Node && event.target.contains(el)) place();
    };
    const onResize = () => {
      styled = false;
      place();
    };
    const sizes = window.ResizeObserver ? new window.ResizeObserver(place) : null;
    const el = field();
    if (el) sizes?.observe(el);
    document.addEventListener("input", onInput, true);
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onFocus);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      sizes?.disconnect();
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onFocus);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      copy?.remove();
      copy = caret = box = null;
      styled = false;
    };
  };

  return {
    read() {
      if (!moved) return point;
      moved = false;
      const el = field();
      point = el && document.activeElement === el ? measure(el) : null;
      return point;
    },
    subscribe(face) {
      faces.add(face);
      stop ??= start();
      moved = true;
      return () => {
        faces.delete(face);
        if (faces.size) return;
        stop?.();
        stop = undefined;
      };
    },
  };
}
