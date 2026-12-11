// Before the account is made, or the bots are isolated: the access keys that are already here go on working after, so the
// owner sees each one and says yes (the gateway's `keys-found`).
import type { FoundKey } from "../../../../../shared/access-keys.mts";
import { KeyRoundIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { agoText } from "../../../lib/kinbot/account/accountModel";
import { AccountDialog, Cancel } from "./AccountDialogs";
import { GoButton } from "./AccountFields";

const reach = ({ scope, roomName }: FoundKey) =>
  scope === null
    ? t("account.keys.nothing")
    : "rooms" in scope
      ? t("account.keys.all")
      : roomName
        ? `#${roomName}`
        : t("account.keys.gone");

export function KeepKeys({
  keys,
  busy,
  onKeep,
  onClose,
}: {
  keys: FoundKey[];
  busy?: boolean;
  onKeep: () => void;
  onClose: () => void;
}) {
  return (
    <AccountDialog
      title={t("account.keys.found.title")}
      sub={t("account.keys.found.text")}
      onClose={onClose}
      onSubmit={onKeep}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={busy}>{t("account.keys.found.keep")}</GoButton>
        </>
      }
    >
      <ul className="acc-panel" aria-label={t("account.keys.title")}>
        {keys.map((key) => (
          <li key={key.id}>
            <div className="acc-row" data-testid="found-key">
              <span className="acc-tile" aria-hidden="true">
                <KeyRoundIcon size={18} />
              </span>
              <span className="acc-row-text">
                <b>{key.name}</b>
                <span>
                  {reach(key)}
                  {" · "}
                  {key.lastUsedAt ? t("account.keys.used", { ago: agoText(key.lastUsedAt) }) : t("account.keys.never")}
                </span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </AccountDialog>
  );
}
