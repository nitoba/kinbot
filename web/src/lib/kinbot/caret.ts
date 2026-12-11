// Where the caret of a text field is on the screen, for the bot that looks at it. A field doesn't say, so a hidden copy of
// its text is laid out once per change; asking again costs a comparison and one rectangle.

type Point = { x: number; y: number };
let copy: HTMLDivElement | null = null;
let last: { key: string; dx: number; dy: number } = { key: "", dx: 0, dy: 0 };

const COPIED = ["font", "letterSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;
/** Past this, laying the text out on every key costs more than a look is worth: the eyes go to the middle. */
const LONG = 4000;

export function caretPoint(field: HTMLTextAreaElement): Point {
  const box = field.getBoundingClientRect();
  const at = field.selectionEnd;
  const key = `${at}:${field.value.length}:${Math.round(box.width)}`;
  if (key !== last.key) last = { key, ...measure(field, at, box.width) };
  return { x: box.left + last.dx, y: box.top + Math.min(last.dy - field.scrollTop, box.height) };
}

function measure(field: HTMLTextAreaElement, at: number, width: number) {
  if (at > LONG) return { dx: width / 2, dy: field.scrollHeight };
  copy ??= document.createElement("div");
  const look = getComputedStyle(field);
  Object.assign(copy.style, {
    position: "fixed",
    visibility: "hidden",
    left: "0",
    top: "0",
    pointerEvents: "none",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    boxSizing: "border-box",
    width: `${width}px`,
  });
  for (const name of COPIED) copy.style[name] = look[name];
  const caret = document.createElement("span");
  caret.textContent = "​";
  copy.replaceChildren(field.value.slice(0, at), caret);
  document.body.append(copy);
  const point = { dx: caret.offsetLeft, dy: caret.offsetTop + caret.offsetHeight / 2 };
  copy.remove();
  return point;
}
