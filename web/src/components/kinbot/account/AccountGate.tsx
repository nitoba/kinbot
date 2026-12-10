// The door of the app. The gateway told the page nobody is signed in (`auth: "password"`), and this decides which screen that
// is, from what the gateway says (`GET /api/account`) and from the one-use link in the address bar, if there was one:
//   no account, a password from before   -> the old password page (`legacy`)
//   a new install, a setup link that works -> "Create your access", the guide's first step
//   a new install, no link or a bad one   -> how to get a link
//   an account, a password link that works -> a new password
//   an account                            -> the sign-in (the password, the e-mail, the code)
// Nothing is signed in here, so nothing is saved in the settings: the language is the page's own.
import { reloadSignedIn } from "../../../lib/pageKey";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { captureLink, dropLink, useLink } from "../../../lib/kinbot/account/accountLink";
import { refreshAccountState, useAccount } from "../../../lib/kinbot/account/accountStore";
import { t } from "../../../lib/i18n";
import { Checking, MissingLink, NewPassword, NoConnection, UnreadableAccount, UsedLink } from "./DoorScreens";
import { SetupStep } from "./SetupStep";
import { SignInScreen } from "./SignIn";
import { useLinkVerdict } from "./useLinkVerdict";

export function AccountGate({ legacy }: { legacy: ReactNode }) {
  const { state, failure } = useAccount();
  const { link } = useLink();
  const [signInAnyway, setSignInAnyway] = useState(false);
  const [changed, setChanged] = useState(false);

  useEffect(() => {
    captureLink();
    void refreshAccountState();
  }, []);

  const retry = useCallback(() => void refreshAccountState(), []);

  const setupToken = link?.kind === "setup" && state?.status === "setup" ? link.token : null;
  const passwordToken = link?.kind === "password" && state?.status === "ready" && !signInAnyway ? link.token : null;
  const setupVerdict = useLinkVerdict("setup", setupToken);
  const passwordVerdict = useLinkVerdict("password", passwordToken);

  if (failure === "account-unreadable") return <UnreadableAccount onRetry={retry} />;
  if (!state) return failure ? <NoConnection onRetry={retry} /> : <Checking />;
  if (failure === "network") return <NoConnection onRetry={retry} />;

  if (state.status === "none") return <>{legacy}</>;

  if (state.status === "unreadable") return <UnreadableAccount onRetry={retry} />;

  if (state.status === "setup") {
    if (!link || link.kind !== "setup") return <MissingLink />;
    if (setupVerdict === "valid")
      return <SetupStep token={link.token} onBadLink={() => dropLink()} onDone={reloadSignedIn} />;
    if (setupVerdict === "bad") return <UsedLink kind="setup" signedUp={false} onSignIn={retry} />;
    return <Checking />;
  }

  // An account exists.
  if (link && !signInAnyway) {
    if (link.kind === "setup") return <UsedLink kind="setup" signedUp onSignIn={() => dropLink()} />;
    if (passwordVerdict === "valid")
      return (
        <NewPassword
          token={link.token}
          onBadLink={() => dropLink()}
          onSaved={(entered) => {
            if (entered) return reloadSignedIn();
            dropLink();
            setChanged(true);
            setSignInAnyway(true);
            retry();
          }}
        />
      );
    if (passwordVerdict === "bad") return <UsedLink kind="password" signedUp onSignIn={() => dropLink()} />;
    return <Checking />;
  }
  return (
    <SignInScreen
      key={`${state.needs}-${changed}`}
      state={state}
      onIn={reloadSignedIn}
      notice={changed ? t("account.signin.changed") : null}
    />
  );
}
