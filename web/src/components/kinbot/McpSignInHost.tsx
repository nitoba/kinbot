// Opens the sign-in for an app from a place that knows only its name (the Needs you card), the way a chat's notice does (issue #72).
// With a notice from a chat in hand, that notice's own session is the one T3 signs in (T3's flow takes a thread); without one (an app T3's gateway
// lists as signed out) the gateway's central sign-in is used. Over remote access, either way, Kinbot's own sign-in comes first.
import { useState } from "react";
import { noticesOf } from "../../lib/kinbot/signInNeeds";
import { environmentOfKey } from "../../lib/kinbot/signInNeedsStore";
import { useApp } from "../../store";
import { GatewaySignInDialog, McpSignInDialog } from "../McpServers";

export function McpSignInHost({
  server,
  environmentId = null,
  onClose,
}: {
  server: string;
  environmentId?: string | null;
  onClose: () => void;
}) {
  // Decided once, when the sign-in opens: a chat's notice arriving (or going) meanwhile would swap the dialog and start the sign-in over,
  // leaving the person on a sign-in page whose sheet is gone.
  const [notice] = useState(() =>
    noticesOf(useApp.getState().threadData as never, environmentOfKey).find(
      (entry) => entry.server === server && (entry.environmentId ?? null) === environmentId,
    ),
  );
  return notice ? (
    <McpSignInDialog notice={notice} onClose={onClose} />
  ) : (
    <GatewaySignInDialog server={server} onClose={onClose} />
  );
}
