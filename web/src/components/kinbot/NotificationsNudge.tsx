// The card on Home that offers the notifications step once, to someone who hasn't decided. The X is remembered on
// this device. Once offered, the card stays while it is used (turn on, send a test) and is gone the next visit.
import { t } from "../../lib/i18n";
import { XIcon } from "../../icons";
import { useEffect, useState } from "react";
import { dismissNudge, loadNotifyState, nudgeDismissed, shouldNudge } from "../../lib/kinbot/notifySetup";
import { NotificationsStep } from "./NotificationsStep";

export function NotificationsNudge() {
  const [hidden, setHidden] = useState(nudgeDismissed);
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    if (hidden) return;
    let live = true;
    void loadNotifyState().then((state) => live && setOffer(shouldNudge(state, false)));
    return () => {
      live = false;
    };
  }, [hidden]);
  if (hidden || !offer) return null;
  return (
    <div data-testid="notifications-nudge" className="kin-swap home-nudge relative">
      <NotificationsStep compact />
      <button
        type="button"
        aria-label={t("common.dismiss")}
        onClick={() => {
          dismissNudge();
          setHidden(true);
        }}
        className="kf-hit absolute top-2 right-2 grid size-7 place-items-center rounded-full text-text-subtle hover:bg-hover"
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
