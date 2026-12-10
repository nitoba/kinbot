// (#204) What the pieces of a bot's card share while it is drawn: the person's choices so far, what is wrong with a field,
// whether the card still takes an answer, and the one way out of it (a button's tap). The registry's components read it; the
// card owns it.
import { createContext, useContext } from "react";
import type { ButtonVariant, UiSpec } from "../../../../shared/ui-spec.mts";
import type { UiFieldProblem, UiValue, UiValues } from "../../../../shared/ui-answer.mts";

export type UiCardContext = {
  spec: UiSpec;
  values: UiValues;
  setValue: (name: string, value: UiValue) => void;
  problems: Record<string, UiFieldProblem>;
  /** The problems show only after a try to send, or once a field was left: not while the person is still typing the first letter. */
  showProblems: boolean;
  /** Nothing can be changed: the answer went out (or is going), the conversation moved on, the chat is archived. */
  locked: boolean;
  /** The card is only being shown (inside a receipt, after the answer): the choices are the ones made, nothing is clickable. */
  frozen: boolean;
  variants: Record<string, ButtonVariant>;
  /** What each button sends, word for word, with the choices made so far ("…" for a required field still empty). */
  sends: Record<string, string>;
  /** The button whose answer is on its way. */
  sending: string | null;
  press: (buttonKey: string) => void;
  /** Whether a click is accepted now (see `useLayoutGuard`). */
  armed: () => boolean;
  /** What the footer says in place of the bot's hint, when something is going on. */
  footer: "idle" | "sending" | "offline" | "access" | "unconfirmed" | "moved" | "archived";
  retry: () => void;
  /** After a try to send with a field wrong: the footer says why nothing was sent. */
  attempted: boolean;
};

export const UiContext = createContext<UiCardContext | null>(null);

export function useUiCard(): UiCardContext {
  const context = useContext(UiContext);
  // i18n-ok: a developer error
  if (!context) throw new Error("A card piece is drawn outside its card");
  return context;
}
