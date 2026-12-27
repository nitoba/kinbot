// The names a message calls, marked in the text as it is written, each in its bot's colour. A text box can't colour a word, so this
// is a copy of the text laid out the same way over it (composer.css, `.kin-marks`): only the marks of it are seen, and the words,
// the caret and the spelling stay the box's own.
import { useLayoutEffect, useMemo, useRef } from "react";
import { mentionSegments } from "../../../../../server/mention-rules.mts";
import { botTextColor } from "../../../lib/character";

/** Who can be called: a name as it is written after the "@", and its bot's colour (none for everyone). */
export type Callable = { name: string; color?: string };

export function MentionMarks({ text, who }: { text: string; who: readonly Callable[] }) {
  const box = useRef<HTMLDivElement>(null);
  const segments = useMemo(
    () =>
      text.includes("@")
        ? mentionSegments(
            text,
            who.map((one) => one.name),
          )
        : [],
    [text, who],
  );
  const marked = segments.some((segment) => segment.bot !== undefined);
  // It scrolls with the box, and fades under the top edge as it does (ComposerShell `fadeField`).
  useLayoutEffect(() => {
    const field = box.current?.parentElement?.querySelector("textarea");
    if (!marked || !field) return;
    const follow = () => {
      if (!box.current) return;
      box.current.scrollTop = field.scrollTop;
      box.current.toggleAttribute("data-faded", field.scrollTop > 2);
    };
    follow();
    field.addEventListener("scroll", follow, { passive: true });
    return () => field.removeEventListener("scroll", follow);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- what is written moves the box without a scroll
  }, [marked, text]);
  if (!marked) return null;
  return (
    <div ref={box} className="kin-marks scroll-thin" aria-hidden="true">
      {segments.map((segment, at) => {
        if (segment.bot === undefined) return segment.text;
        const color = who.find((one) => one.name === segment.bot)?.color;
        return (
          <mark key={at} style={color ? { color: botTextColor(color) } : undefined}>
            {segment.text}
          </mark>
        );
      })}
      {/* A new line with nothing on it yet takes its place, as in the box. */}
      {"​"}
    </div>
  );
}
