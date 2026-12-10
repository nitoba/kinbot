// What a bot or a helper wrote to justify a request (owner's rule, #226): its own words, as plain text with its name, just above
// Kinbot's sealed card and never inside it. ApprovalCard draws it for every approval, wherever the approval is.
import { t } from "../../lib/i18n";
import { helperBlock } from "../../lib/kinbot/helpers";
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
