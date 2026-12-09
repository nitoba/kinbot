// How a request card hears back after it sent an answer. A fulfilled RPC only acknowledges the submission: the card
// resolves when the server's snapshot says so. The ref also guards several events before React commits the disabled
// controls. Never render a raw transport error: a secret provider may echo what was typed.
import { useLayoutEffect, useRef, useState } from "react";
import { CircleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { Strip } from "./Strip";

export type ResponseState = "idle" | "submitting" | "submitted" | "error";

export function useRequestResponse(pending: boolean) {
  const [state, setState] = useState<ResponseState>("idle");
  const locked = useRef(false);
  const canRespond = useRef(pending);
  useLayoutEffect(() => {
    canRespond.current = pending;
  }, [pending]);
  const send = async (action: () => Promise<void>, onSubmitted?: () => void) => {
    // Resolves whether the answer went out (Needs you's reply waits on it)
    if (!canRespond.current || locked.current) return false;
    locked.current = true;
    setState("submitting");
    try {
      await action();
      onSubmitted?.();
      setState("submitted");
      return true;
    } catch {
      locked.current = false;
      setState("error");
      return false;
    }
  };
  return { state, send, disabled: !pending || state === "submitting" || state === "submitted" };
}

/** What the footer's hint says while the answer is on its way (and once it went out); null when there is nothing to say. */
export function ResponseHint({ pending, state }: { pending: boolean; state: ResponseState }) {
  if (!pending || (state !== "submitting" && state !== "submitted")) return null;
  return (
    <span role="status" data-response={state}>
      {state === "submitting" ? t("card.resp.sending") : t("card.resp.sent")}
    </span>
  );
}

/** The red line over the footer when the answer didn't go out; the buttons stay live so the person can try again. */
export function ResponseError({ pending, state, text }: { pending: boolean; state: ResponseState; text?: string }) {
  if (!pending || state !== "error") return null;
  return (
    <Strip tone="danger" role="alert" icon={<CircleAlertIcon size={14} />}>
      {text ?? t("card.resp.error")}
    </Strip>
  );
}
