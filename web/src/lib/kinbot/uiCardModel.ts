// (#204) The glue between a card and the chat: the command that sends its answer, and the words around it.
import type { WorkCommand } from "../runtimeApi";
import { t } from "../i18n";
import type { UiWords } from "../../../../shared/ui-answer.mts";

/** Sent like any message the person types, with the id the card gives it, so a resend is the same message and a reload finds the card answered. */
export function answerCommand(threadId: string, messageId: string, text: string, active: boolean): WorkCommand {
  return {
    type: "message.dispatch",
    threadId,
    messageId,
    commandId: messageId,
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    deliveryIntent: "auto",
    dispatchMode: { type: active ? "queue_after_active" : "start_immediately" },
  };
}

export const uiWords = (): UiWords => ({ yes: t("ui.yes"), no: t("ui.no") });
