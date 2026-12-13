// (#301) Hold to approve: on a touch screen, an approval that spends money or can't be undone asks for a ~0.6 s hold instead of a
// tap, so a thumb resting on the card approves nothing. Releasing early cancels. Only the finger holds: the keyboard (Enter,
// Space), a mouse and a screen reader's activation approve at once, like every other approval.
import { useCallback, useEffect, useRef, useState } from "react";

export const HOLD_MS = 600;
/** How long after a finger leaves the button its own click may still arrive. */
const TOUCH_CLICK_MS = 700;
/** A finger that moves this far off the button has let go of it. */
const SLOP_PX = 12;

const AMOUNT = /(?:R\$|US\$|\$|€|£|¥)\s?\d|\b\d[\d.,]*\s?(?:BRL|USD|EUR|GBP|reais|d[oó]lares|dollars|euros)\b/i;
const MONEY_WORDS =
  /\b(?:pay(?:s|ing|ment|ments)?|pague|purchas(?:e|es|ing)|buy(?:ing)?|checkout|transfer(?:s|ring)?|wire|refund|send money|subscribe|donat(?:e|ion)|withdraw(?:al)?|deposit|invoice|charge|pix|boleto|pagar|pagamento|comprar|compra|transferir|transfer[eê]ncia|cobran[çc]a|cobrar|assinar|assinatura|sacar|saque|depositar|doar|doa[çc][aã]o|fatura|reembolso)\b/i;
const IRREVERSIBLE_WORDS =
  /\b(?:delet(?:e|es|ing)|permanently|erase|wipe|destroy|purge|drop|unsubscribe|close (?:my |the |your )?account|cancel (?:my |the |your )?(?:account|subscription|order)|send (?:an? |the )?(?:e-?mail|message|sms)|excluir|apagar|deletar|remover permanentemente|cancelar (?:a |minha |sua )?(?:conta|assinatura|compra)|enviar (?:o |um |a )?(?:e-?mail|mensagem))\b/i;
const IRREVERSIBLE_COMMANDS = [
  /(?:^|[\s;&|(])(?:sudo\s+)?rm\s+(?:[^\n;&|]*\s)?(?:-[a-zA-Z]*[rRf][a-zA-Z]*|--recursive|--force)\b/,
  /(?:^|[\s;&|(])(?:shred|wipefs|mkfs(?:\.\w+)?)\b/,
  /(?:^|[\s;&|(])dd\s[^\n]*\bof=/,
  /\bgit\s+push\b[^\n;&|]*(?:--force\b|--force-with-lease\b|\s-f\b|--delete\b|\s\+\S|\s:\S)/,
  /\bgit\s+reset\s+[^\n;&|]*--hard\b/,
  /\bgit\s+clean\s+[^\n;&|]*-[a-zA-Z]*f/,
  /\bgit\s+branch\s+[^\n;&|]*-D\b/,
  /\bgit\s+(?:stash\s+(?:drop|clear)|reflog\s+expire|filter-branch|filter-repo)\b/,
  /\b(?:drop\s+(?:table|database|schema|index)|truncate\s+table|delete\s+from)\b/i,
  /\bgh\s+(?:repo|release|secret|variable)\s+delete\b/,
  /\bkubectl\s+delete\b/,
  /\bdocker\s+(?:rm|rmi|system\s+prune|volume\s+(?:rm|prune)|image\s+prune)\b/,
  /\bterraform\s+destroy\b|\bterraform\s+apply\b[^\n]*-destroy\b/,
  /\bfind\b[^\n;&|]*\s-delete\b/,
  /\brsync\b[^\n;&|]*--delete/,
  /\btruncate\s+(?:-s\s*0|--size[= ]0)\b/,
  /\bcrontab\s+-r\b/,
  /\bnpm\s+unpublish\b/,
  /\bflushall\b|\bflushdb\b/i,
];

/**
 * Whether an approval spends money or can't be undone, from what it asks: a command is judged by what it runs (deleting
 * recursively or by force, rewriting history, dropping data) and by money in it; a connected app's or a tool's request by its
 * words (pay, buy, transfer, Pix, boleto; delete, send an email) and by an amount. File edits are neither: they can be undone.
 */
export function needsHold(requestKind: string | undefined, text: string | undefined): boolean {
  const body = text ?? "";
  if (!body.trim() || requestKind === "file-change" || requestKind === "file-read") return false;
  if (AMOUNT.test(body)) return true;
  if (requestKind === "command") return IRREVERSIBLE_COMMANDS.some((pattern) => pattern.test(body));
  return MONEY_WORDS.test(body) || IRREVERSIBLE_WORDS.test(body) || IRREVERSIBLE_COMMANDS.some((p) => p.test(body));
}

/** A finger, not a mouse: the hold is offered where a thumb can land by mistake. */
export function useCoarsePointer(): boolean {
  const query = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
  const [coarse, setCoarse] = useState(() => query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const change = () => setCoarse(query.matches);
    query.addEventListener?.("change", change);
    return () => query.removeEventListener?.("change", change);
  }, [query]);
  return coarse;
}

const buzz = (pattern: number | number[]) => {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* no haptics here */
  }
};

export type HoldPhase = "idle" | "holding" | "done";

/**
 * The button's handlers: a touch starts the hold (a short buzz), letting go early or sliding off cancels it, a full hold
 * approves (a second buzz). The click that follows a touch is the touch's own and is dropped; any other click (Enter, Space,
 * a mouse, a screen reader) approves at once.
 */
export function useHold({
  enabled,
  disabled,
  approve,
  onPhase,
}: {
  enabled: boolean;
  disabled: boolean;
  approve: () => void;
  onPhase?: (phase: HoldPhase) => void;
}) {
  const [phase, setPhaseState] = useState<HoldPhase>("idle");
  const [tooShort, setTooShort] = useState(false);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  /** When a finger last touched or left the button: the click a touch makes comes right after it. */
  const lastTouch = useRef(-Infinity);
  const latest = useRef({ approve, onPhase });
  useEffect(() => {
    latest.current = { approve, onPhase };
  });

  const setPhase = useCallback((next: HoldPhase) => {
    setPhaseState(next);
    latest.current.onPhase?.(next);
  }, []);
  const stop = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => {
    if (!tooShort) return;
    const id = window.setTimeout(() => setTooShort(false), 1600);
    return () => window.clearTimeout(id);
  }, [tooShort]);

  const cancel = useCallback(() => {
    lastTouch.current = performance.now();
    if (timer.current === null) return;
    stop();
    if (performance.now() - started.current < HOLD_MS * 0.6) setTooShort(true);
    setPhase("idle");
  }, [setPhase, stop]);

  const handlers = {
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (!enabled || disabled || event.pointerType === "mouse" || event.button !== 0) return;
      lastTouch.current = performance.now();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* the hold still works without capture */
      }
      started.current = performance.now();
      setTooShort(false);
      setPhase("holding");
      buzz(8);
      stop();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        setPhase("done");
        buzz([14, 50, 22]);
        latest.current.approve();
      }, HOLD_MS);
    },
    onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (timer.current === null) return;
      const box = event.currentTarget.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      if (x < box.left - SLOP_PX || x > box.right + SLOP_PX || y < box.top - SLOP_PX || y > box.bottom + SLOP_PX)
        cancel();
    },
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (enabled && event.pointerType !== "mouse") cancel();
    },
    onPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (enabled && event.pointerType !== "mouse") cancel();
    },
    onContextMenu: (event: React.MouseEvent) => {
      if (enabled && performance.now() - lastTouch.current < 1500) event.preventDefault(); // A long press is the hold
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      // The click a touch makes is the touch's own: the hold already decided, approved or not.
      if (enabled && (timer.current !== null || performance.now() - lastTouch.current < TOUCH_CLICK_MS)) {
        event.preventDefault();
        return;
      }
      if (!disabled) latest.current.approve();
    },
  };
  return { phase, tooShort, handlers, reset: () => setPhase("idle") };
}
