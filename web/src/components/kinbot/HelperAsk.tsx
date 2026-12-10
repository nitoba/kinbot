// What a bot or a helper wrote to justify a request (owner's rule, #226): its own words, as plain text with its name, just above
// Kinbot's sealed card and never inside it. ApprovalCard and SecretCard draw it for every request, wherever the request is.
import type { ReactNode } from "react";
import { t } from "../../lib/i18n";
import { botOfProject } from "../../lib/kinbot/access";
import { dataLine, helperBlock, helperName, isHelperShell } from "../../lib/kinbot/helpers";
import { useApp } from "../../store";
import { MaskedText } from "./SecretMark";

/** What is said about a request: its reason, else the title it was given when there is no command to read. */
export function reasonOf(item: { reason?: unknown; title?: unknown; prompt?: unknown }): string {
  const reason = typeof item.reason === "string" ? helperBlock(item.reason, 600).trim() : "";
  if (reason) return reason;
  const command = typeof item.prompt === "string" && item.prompt.trim() !== "";
  return !command && typeof item.title === "string" ? helperBlock(item.title, 200).trim() : "";
}

/** "Atlas says: …". Not a card: no seal, no frame, never `data-kin-trusted`. With nothing said, the name alone when `named`. */
export function Says({ name, text, named }: { name: string; text: string; named?: boolean }) {
  if (!text && !named) return null;
  return (
    <p className="kin-says" data-helper-words="">
      <b className="kin-says-who" title={name}>
        {text ? t("approval.says", { name }) : name}
      </b>
      {text ? (
        <span className="kin-says-text">
          <MaskedText text={text} interactive={false} />
        </span>
      ) : null}
    </p>
  );
}

/** Who asks in a conversation: the bot, or the helper whose conversation it is (its own name, so never for the sealed card). */
export function useAsker(threadId: string, helper?: string) {
  const own = useApp((state) => {
    const shell = state.threads[threadId];
    return isHelperShell(shell) ? helperName(shell?.title) || t("helper.title.fallback") : null;
  });
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId)?.name);
  const named = helper === undefined ? own : helperName(helper);
  return { name: named ?? bot ?? t("approval.theBot"), byHelper: named !== null, bot };
}

/** Kinbot's sealed card (`children`), and above it, outside the seal, what the asker says about its request (#226, #234). */
export function Asked({
  asker,
  text,
  children,
}: {
  asker: ReturnType<typeof useAsker>;
  text: string;
  children: ReactNode;
}) {
  return (
    <div className="kin-ask">
      <Says name={asker.name} text={text} named={asker.byHelper} />
      {children}
    </div>
  );
}

/**
 * A value somebody else chose (a key's name, a field's, a server's) that a sealed card can't do without: one capped line of
 * plain text in its own face, its direction its own, a masked secret as dots. The words around it are Kinbot's.
 */
export function SaidValue({ value, cap }: { value: unknown; cap?: number }) {
  return (
    <bdi className="kin-said-value" data-said-value="">
      <MaskedText text={dataLine(value, cap)} interactive={false} />
    </bdi>
  );
}
