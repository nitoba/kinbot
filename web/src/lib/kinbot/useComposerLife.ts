// What the composer acts out (docs/design/motion/composer.html): whether someone is writing in it, a file is over it, a
// message has just left. The bot behind it, its light and the conversation around it follow these. It decides nothing about
// what is written or sent.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { caretPoint } from "./caret";

/** How long the bot stays up after a message leaves, for its hop, before the run brings it back. */
const HOP_MS = 1500;
/** `dragover` keeps coming while a file is over the page; when it stops, the file is gone. */
const DRAG_GONE_MS = 450;

export type ComposerTone = "working" | "waiting" | "offline" | null;

const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");

export function useComposerLife({
  field,
  written,
  dictating,
  working,
  question,
  onFiles,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  /** Something is in it to send. */
  written: boolean;
  dictating: boolean;
  /** The bot is at work in this conversation. */
  working: boolean;
  /** A question is up behind the composer, with the bot's face on it: the bot isn't shown twice. */
  question: boolean;
  onFiles: (files: FileList) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [engaged, setEngaged] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [hops, setHops] = useState(0);
  const [hopping, setHopping] = useState(false);
  const [tab, setTab] = useState<ComposerTone>(null);
  const byItself = useRef(false);
  const away = useRef(false);

  // A chat that opens puts the caret in its composer. Nobody has asked to write yet, so nothing rises.
  const quietly = useCallback((focus: () => void) => {
    byItself.current = true;
    try {
      focus();
    } finally {
      byItself.current = false;
    }
  }, []);
  const engage = useCallback(() => setEngaged(true), []);
  const onFocus = (event: FocusEvent) => {
    if (event.target !== field.current || byItself.current) return;
    // Coming back to the window gives the field its focus back: as it was left.
    if (away.current) away.current = false;
    else engage();
  };
  const onBlur = (event: FocusEvent) => {
    if (event.target === field.current && document.activeElement === event.target) {
      away.current = true;
      return;
    }
    if (!root.current?.contains(event.relatedTarget)) setEngaged(false);
  };

  const sent = useCallback(() => {
    setHops((count) => count + 1);
    setHopping(true);
  }, []);
  useEffect(() => {
    if (!hopping) return;
    const timer = window.setTimeout(() => setHopping(false), HOP_MS);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each message starts the wait again
  }, [hopping, hops]);

  // A file dragged anywhere over this conversation is for its composer. A side chat sits inside its parent's page, so each
  // one answers only for the innermost conversation under the file.
  const receive = useRef(onFiles);
  useEffect(() => {
    receive.current = onFiles;
  });
  useEffect(() => {
    const view = root.current?.closest<HTMLElement>(".chat-view") ?? root.current;
    if (!view) return;
    let timer = 0;
    const over = (on: boolean) => {
      window.clearTimeout(timer);
      setDropping(on);
      if (on) timer = window.setTimeout(() => setDropping(false), DRAG_GONE_MS);
    };
    const mine = (event: DragEvent) =>
      hasFiles(event) && event.target instanceof Element && (event.target.closest(".chat-view") ?? view) === view;
    const drag = (event: DragEvent) => {
      if (!mine(event)) return;
      event.preventDefault();
      over(true);
    };
    const drop = (event: DragEvent) => {
      if (!mine(event) || event.defaultPrevented) return;
      event.preventDefault();
      over(false);
      if (event.dataTransfer?.files.length) receive.current(event.dataTransfer.files);
    };
    view.addEventListener("dragover", drag);
    view.addEventListener("drop", drop);
    return () => {
      window.clearTimeout(timer);
      view.removeEventListener("dragover", drag);
      view.removeEventListener("drop", drop);
    };
  }, []);

  const up = !question && (engaged || written || dictating || dropping || hopping || working || !!tab);
  // The page learns that something stands on the composer, so what floats above it (Scroll to latest, the strips) moves up.
  useLayoutEffect(() => {
    const view = root.current?.closest<HTMLElement>(".chat-view");
    if (!up) return;
    view?.setAttribute("data-composer-up", "");
    return () => view?.removeAttribute("data-composer-up");
  }, [up]);

  // The eyes follow the caret while someone writes; otherwise they are the pointer's, as any face's.
  const gaze = useCallback(() => {
    const el = field.current;
    return el && document.activeElement === el ? caretPoint(el) : null;
  }, [field]);

  return {
    root,
    up,
    hops,
    hopping,
    dropping,
    tab,
    setTab,
    quietly,
    engage,
    sent,
    gaze,
    rootProps: {
      ref: root,
      onFocus,
      onBlur,
      "data-lit": engaged ? "" : undefined,
      "data-tone": question ? undefined : (tab ?? (working ? "working" : undefined)),
      "data-drop": dropping ? "" : undefined,
      "data-rec": dictating ? "" : undefined,
    },
  };
}

export type ComposerLife = ReturnType<typeof useComposerLife>;
