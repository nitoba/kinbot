// Chat width (Settings › Appearance › This device): how wide a conversation is, Normal, Wide or the whole window. A choice of THIS
// device, as the text size. It is a switch on <html> (`data-chat-width`, none for Normal) that chat-width.css reads; a phone never
// has it, where the conversation already has the whole screen.
import { MOBILE_LAYOUT_QUERY } from "../layout";
import { deviceChoice } from "./deviceChoice";
import { keepPlace } from "./keepPlace";

export const CHAT_WIDTHS = ["normal", "wide", "full"] as const;
export type ChatWidth = (typeof CHAT_WIDTHS)[number];

const choice = deviceChoice("kinbot.chatWidth", CHAT_WIDTHS);
export const setChatWidth = choice.set;
export const useChatWidth = (): ChatWidth => choice.use() ?? "normal";

/** Wears this device's choice, now and whenever it changes, here or in another tab. */
export function watchChatWidth(root: HTMLElement = document.documentElement) {
  const phone = window.matchMedia?.(MOBILE_LAYOUT_QUERY);
  const wear = () => {
    const width = phone?.matches ? null : choice.get();
    const next = width === "normal" || !width ? undefined : width;
    if (root.dataset.chatWidth === next) return;
    keepPlace(() => {
      if (next) root.dataset.chatWidth = next;
      else delete root.dataset.chatWidth;
    });
  };
  wear();
  phone?.addEventListener?.("change", wear);
  const stop = choice.subscribe(wear);
  return () => {
    phone?.removeEventListener?.("change", wear);
    stop();
  };
}
