// The composer's frame, the same for a chat, a side chat and a room (docs/design/motion/composer.html, composer.css): the
// question that rises behind it, the bot and its tab, the light round the edge and under it, the place a file lands, and in
// the middle what the screen writes with. The screens own every word and every send; this only holds them.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../../lib/i18n";
import type { ComposerLife } from "../../../lib/kinbot/useComposerLife";
import type { QuestionDockApi } from "../../../lib/kinbot/useQuestionDock";
import { reducedMotion } from "../../../lib/kinbot/faceMotion";
import { QuestionDock } from "../QuestionDock";
import { ComposerBots, type ComposerFace } from "./ComposerBots";

export function ComposerShell({
  life,
  dock,
  faces,
  dictating,
  working,
  tab,
  above,
  menu,
  compact = false,
  style,
  children,
}: {
  life: ComposerLife;
  /** The bot's questions, rising behind it; Home asks no bot anything yet, so it has none. */
  dock?: QuestionDockApi;
  faces: readonly ComposerFace[];
  dictating: boolean;
  working: boolean;
  /** The status, rising beside the bot. */
  tab?: ReactNode;
  /** Over the composer, in the page: an error. */
  above?: ReactNode;
  /** The @ list: over the bot and its tab. */
  menu?: ReactNode;
  /** No line about the keys under it. */
  compact?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className="chat-composer shrink-0" style={style} {...life.rootProps}>
      <div className="composer-content mx-auto w-full">
        {above}
        {dock && <QuestionDock dock={dock} />}
        <div className="kin-cmp" data-up={life.up ? "" : undefined}>
          <span className="kin-cmp-aura" aria-hidden="true" />
          <ComposerBots faces={faces} life={life} dictating={dictating} working={working} />
          {tab}
          <div data-question={dock?.mode === "open" ? "" : undefined} className="composer-shell">
            {menu}
            <div className="kin-cmp-in">{children}</div>
            <span className="kin-cmp-edge" aria-hidden="true" />
            <span className="kin-cmp-light" aria-hidden="true">
              <i />
            </span>
            <span className="kin-cmp-drop" aria-hidden={!life.dropping} role="status">
              {life.dropping ? t("composer.dropHere") : ""}
            </span>
          </div>
        </div>
      </div>
      {!compact &&
        (dictating ? (
          <p className="kin-cmp-foot" aria-hidden="true">
            <kbd>Esc</kbd> {t("dm.mic.discards")}
          </p>
        ) : (
          <p className="kin-cmp-foot" aria-hidden="true">
            <kbd>Enter</kbd> {t("composer.keySends")} <span>·</span> <kbd>Shift</kbd> <kbd>Enter</kbd>{" "}
            {t("composer.keyBreaks")}
          </p>
        ))}
    </div>
  );
}

const IDEA_MS = 4200;

/** A few things to ask a bot nobody has written to yet. */
export const ideasFor = (name: string) => [
  t("composer.ideaCan", { name }),
  t("composer.ideaFile", { name }),
  t("composer.ideaTask"),
];

/** In a conversation with nothing in it yet, the hint fades through a few things one could ask. The real hint stays the field's. */
export function ComposerIdeas({ first, ideas }: { first: string; ideas: readonly string[] }) {
  const [at, setAt] = useState(0);
  const lines = [first, ...ideas];
  useEffect(() => {
    if (reducedMotion()) return;
    const timer = window.setInterval(() => setAt((now) => now + 1), IDEA_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="kin-cmp-idea" aria-hidden="true">
      <span key={at}>{lines[at % lines.length]}</span>
    </span>
  );
}

/** The browser that grows a field by itself does it in the page's own layout: nothing here reads or writes its height. */
const GROWS_ITSELF = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content") === true;

/** The field grows with what is written, up to a point; past it the first line fades under the top edge. The point is the
 * stylesheet's `max-height` where it says one (it knows a phone), and `max` where it doesn't. */
export function fitField(field: HTMLTextAreaElement | null, max: number) {
  if (!field) return;
  if (GROWS_ITSELF) {
    if (field.style.getPropertyValue("field-sizing")) return;
    field.style.setProperty("field-sizing", "content");
    if (window.getComputedStyle(field).maxHeight === "none") field.style.maxHeight = `${max}px`;
    return;
  }
  const height = `${Math.min(wordsHeight(field), max)}px`;
  if (field.style.height !== height) field.style.height = height;
  fadeField(field);
}

const COPIED = [
  "box-sizing",
  "padding",
  "border-width",
  "border-style",
  "font",
  "letter-spacing",
  "line-height",
  "overflow-wrap",
  "white-space",
  "tab-size",
] as const;
let measure: HTMLTextAreaElement | null = null;

/** How tall the words are, read off a copy outside the page's flow: shrinking the field itself to measure it lays the conversation out twice. */
function wordsHeight(field: HTMLTextAreaElement): number {
  if (!measure) {
    measure = document.createElement("textarea");
    measure.tabIndex = -1;
    measure.setAttribute("aria-hidden", "true");
    measure.style.cssText =
      "position:fixed;top:0;left:-9999px;height:0;visibility:hidden;overflow:hidden;contain:strict";
  }
  const look = window.getComputedStyle(field);
  for (const name of COPIED) measure.style.setProperty(name, look.getPropertyValue(name));
  measure.style.width = `${field.offsetWidth}px`;
  measure.placeholder = field.placeholder;
  measure.value = field.value;
  // On the page only while it is read: nothing else should find a second field there.
  document.body.append(measure);
  const height = measure.scrollHeight;
  measure.remove();
  return height;
}

export function fadeField(field: HTMLTextAreaElement) {
  field.toggleAttribute("data-faded", field.scrollTop > 2);
}
export const FIELD_MAX = 200;
