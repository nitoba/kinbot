// The sign-ins that wait on you (issue #72), read from the chats this device has loaded, from what Kinbot signed in itself and from T3's
// gateway. See lib/kinbot/signInNeeds.ts for how they fold into one item.
import { useMemo, useSyncExternalStore } from "react";
import { gatewaySignIn, mcpApi, onMcpChange } from "../../lib/mcp";
import { oauthApi } from "../../lib/kinbot/phoneSignIn";
import { groupSignIns, noticesOf, type SignInNeed } from "../../lib/kinbot/signInNeeds";
import { botOfThread } from "../../lib/kinbot/sendAccess";
import { environmentOfKey, machineLabel } from "../../lib/kinbot/signInNeedsStore";
import { perThread, useEveryThread } from "../../lib/kinbot/threadParts";
import { useApp } from "../../store";

type Remote = { signedIn: { server: string; at: string }[]; refused: string[]; signedOut: string[] };
const NONE: Remote = { signedIn: [], refused: [], signedOut: [] };

// What the gateway says is read once for every place that shows it (the sidebar's count, the page, the card) and again whenever the connected
// apps change anywhere in the app, not once per place.
let remote: Remote = NONE;
const subscribers = new Set<() => void>();
let stopWatching: (() => void) | null = null;
let round = 0;

async function refresh() {
  const mine = ++round;
  const [needs, list] = await Promise.allSettled([oauthApi.needs(), mcpApi.list()]);
  if (mine !== round) return;
  const servers = list.status === "fulfilled" && list.value.supported ? Object.entries(list.value.servers) : [];
  remote = {
    signedIn: needs.status === "fulfilled" ? needs.value.signedIn : [],
    refused: needs.status === "fulfilled" ? needs.value.servers : [],
    // A server T3's gateway wants signed in, that is on and that no chat has said anything about yet.
    signedOut:
      list.status === "fulfilled"
        ? servers
            .filter(([name, server]) => server.enabled && gatewaySignIn(list.value, name) === "signed-out")
            .map(([name]) => name)
        : [],
  };
  subscribers.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    void refresh();
    stopWatching = onMcpChange(() => void refresh());
  }
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) {
      stopWatching?.();
      stopWatching = null;
    }
  };
}

/** The servers Kinbot itself signed in (over remote access) and when: a notice from before that is answered, and T3's gateway not knowing is no matter. */
export function useKinbotSignIns(): { server: string; at: string }[] {
  return useSyncExternalStore(subscribe, () => remote).signedIn;
}

const botOfNow = (threadId: string) => botOfThread(useApp.getState(), threadId);

const noticeItems = perThread(({ items }) => Object.values(items).filter((item) => item.type === "system_notice"));

/** The apps waiting on a sign-in, one entry each, however many chats asked. Empty when none. */
export function useSignInNeeds(): SignInNeed[] {
  const notices = useEveryThread(noticeItems);
  const gateway = useSyncExternalStore(subscribe, () => remote);
  // A sign-in on this device (`markSignedIn`) tells `onMcpChange`, which reads the gateway again: `gateway` is then a new object.
  return useMemo(
    () =>
      groupSignIns({
        notices: noticesOf(
          Object.fromEntries(Object.entries(notices).map(([key, items]) => [key, { items: { ...items } }])),
          environmentOfKey,
        ),
        botOf: botOfNow,
        machineOf: machineLabel,
        ...gateway,
      }),
    [notices, gateway],
  );
}
