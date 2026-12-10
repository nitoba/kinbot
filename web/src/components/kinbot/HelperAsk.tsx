// A helper's approval request, drawn the way the owner's rule says (#226): the request is Kinbot's own sealed card, which names the
// helper that asks and holds the command; what the helper wrote to justify it (its reason, or its title when it gave none) is its own
// text, so it sits above the card as plain words with the helper's name, never inside the seal. Used by the helper's panel and by the
// approvals a conversation draws for its helpers.
import { t } from "../../lib/i18n";
import { helperBlock } from "../../lib/kinbot/helpers";
import type { Entry } from "../../lib/transcript";
import { ApprovalCard } from "./ApprovalCard";
import { MaskedText } from "./SecretMark";

/** What a helper says about its own request: its reason, else the title it gave when there is no command to read. */
export function reasonOf(item: { reason?: unknown; title?: unknown; prompt?: unknown }): string {
  const reason = typeof item.reason === "string" ? helperBlock(item.reason, 600) : "";
  if (reason) return reason;
  const command = typeof item.prompt === "string" && item.prompt.trim() !== "";
  return !command && typeof item.title === "string" ? helperBlock(item.title, 200) : "";
}

/** The helper's words, as plain text with its name. Not a card: no seal, no frame, never `data-kin-trusted`. */
export function HelperSays({ name, text }: { name: string; text: string }) {
  if (!text) return null;
  return (
    <p className="kin-says" data-helper-words="">
      <b className="kin-says-who">{t("panel.says", { name })}</b>
      <span className="kin-says-text">
        <MaskedText text={text} interactive={false} />
      </span>
    </p>
  );
}

export function HelperApproval({
  entry,
  threadId,
  name,
  anchor,
}: {
  entry: Extract<Entry, { kind: "approval" }>;
  threadId: string;
  /** The helper that asks, as plain text. */
  name: string;
  /** False: this is a second copy of a card the conversation draws, so it takes no element id. */
  anchor?: false;
}) {
  return (
    <div className="kin-helper-ask">
      <HelperSays name={name} text={reasonOf(entry.item)} />
      <ApprovalCard entry={entry} threadId={threadId} asker={name} anchor={anchor} />
    </div>
  );
}
