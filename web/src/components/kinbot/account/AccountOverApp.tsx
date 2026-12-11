// What the account puts over the running app: the sign-in when the session ended, and "Choose a new password" when the link of
// `kinbot password` is opened where the person is still signed in (they forgot it, and Settings asks for the current one). The
// app stays mounted under either. A link that says it makes the first access has nothing to do here, so it is dropped.
import { reloadSignedIn } from "../../../lib/pageKey";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { dropLink, useLink } from "../../../lib/kinbot/account/accountLink";
import { useAccount } from "../../../lib/kinbot/account/accountStore";
import { t } from "../../../lib/i18n";
import { toast } from "../../../store";
import { NewPassword, UsedLink } from "./DoorScreens";
import { SessionEnded } from "./SessionEnded";
import { useAlone } from "./useAlone";
import { useLinkVerdict } from "./useLinkVerdict";

export function AccountOverApp() {
  const link = useLink((store) => store.link);
  const ready = useAccount((store) => store.state?.status === "ready");
  const token = link?.kind === "password" ? link.token : null;
  const verdict = useLinkVerdict("password", token);
  useEffect(() => {
    if (ready && link?.kind === "setup") dropLink();
  }, [ready, link]);
  if (token && (verdict === "valid" || verdict === "bad"))
    return <LinkOverApp token={token} good={verdict === "valid"} />;
  return <SessionEnded />;
}

function LinkOverApp({ token, good }: { token: string; good: boolean }) {
  useAlone();
  return createPortal(
    <div
      className="acc-over"
      data-alone=""
      data-kin-trusted=""
      role="dialog"
      aria-modal="true"
      aria-label={t("account.newpass.title")}
    >
      {good ? (
        <NewPassword
          token={token}
          onCancel={dropLink}
          onBadLink={() => {
            dropLink();
            toast(t("account.error.bad-link"));
          }}
          // Every device was signed out, this one too: in with the new password or at the door, the page starts over.
          onSaved={reloadSignedIn}
        />
      ) : (
        <UsedLink kind="password" signedUp action={t("account.link.back")} onSignIn={dropLink} />
      )}
    </div>,
    document.body,
  );
}
