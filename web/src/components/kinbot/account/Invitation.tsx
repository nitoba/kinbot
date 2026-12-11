// The invitation on Home for an install from before accounts (board "39 · Quem já usava o Kinbot"): a notice, never a wall.
// Nothing locks on update, and "Not now" puts it away for a week. Creating the access opens the same dialog Settings has, which
// asks today's password to confirm it is the owner and can keep it as the account's. Once there is an account the notice is gone.
import { useState } from "react";
import { ArrowRightIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { useAccount } from "../../../lib/kinbot/account/accountStore";
import { KinbotMark } from "../KinbotMark";
import { Pill } from "../../ui";
import { CreateAccessDialog } from "./AccountDialogs";

const KEY = "kinbot.account.invite.until";
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether "Not now" is still in force: the time it ends is kept on this device only. */
export function inviteSnoozed(now = Date.now()): boolean {
  try {
    return Number(localStorage.getItem(KEY)) > now;
  } catch {
    return false;
  }
}

export function snoozeInvite(now = Date.now()) {
  try {
    localStorage.setItem(KEY, String(now + WEEK_MS));
  } catch {
    /* it only means the notice comes back when the page does */
  }
}

/** `quiet`: the page has a main button of its own (the first bot), so this one is a second choice. */
export function AccountInvitation({ quiet = false }: { quiet?: boolean } = {}) {
  const open = useAccount((store) => store.state?.status === "none" && store.state.canCreate);
  const [hidden, setHidden] = useState(() => inviteSnoozed());
  const [dialog, setDialog] = useState(false);
  if (!open) return null;
  return (
    <>
      <section
        className="acc-invite acc-invite-home"
        data-hidden={hidden || undefined}
        aria-label={t("account.invite.title")}
        data-testid="account-invite"
      >
        <KinbotMark size={46} mood="happy" />
        <div className="acc-invite-text">
          <h2>{t("account.invite.title")}</h2>
          <p>{t("account.invite.text")}</p>
        </div>
        <div className="acc-invite-actions">
          <Pill
            variant="ghost"
            onClick={() => {
              snoozeInvite();
              setHidden(true);
            }}
          >
            {t("account.invite.later")}
          </Pill>
          <Pill variant={quiet ? "soft" : "primary"} onClick={() => setDialog(true)}>
            {t("account.invite.create")}
            <ArrowRightIcon size={15} aria-hidden="true" />
          </Pill>
        </div>
      </section>
      {dialog && <CreateAccessDialog onClose={() => setDialog(false)} />}
    </>
  );
}
