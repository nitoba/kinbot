// fork (#89): the tab title and the installed app's icon badge say the number Needs you says (the sidebar's count:
// requests, failures, missed routine runs, budget pauses and Health limits). Before, the badge counted only each bot's
// main-thread request and the title counted bots with unread replies, so the icon could read lower than the list it
// points to. Rendered inside the Work overview's provider, where that count is read.
import { useEffect } from "react";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { syncAppBadge } from "../../lib/notification";
import { useNeedsCount } from "./useNeedsYou";

export function NeedsTitleBadge() {
  const count = useNeedsCount();
  useEffect(() => {
    document.title = count ? `(${count}) ${PRODUCT_NAME}` : PRODUCT_NAME;
    syncAppBadge(count);
  }, [count]);
  return null;
}
