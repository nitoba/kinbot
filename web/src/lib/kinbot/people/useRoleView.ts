// One reading of a page a role opens, for a page that is a single answer of the gateway: read when it opens, when the role or the
// organization changes and when the window is looked at again. Nothing of it outlives the page.
import { useCallback, useEffect, useRef, useState } from "react";
import { useMembership } from "./personStore.ts";
import { orgInView, roleRequest } from "./roleRequest.ts";

export function useRoleView<T>(path: string) {
  const here = orgInView();
  const permissions = JSON.stringify(useMembership()?.permissions);
  const [read, setRead] = useState<{ org: string | null; view: T | null; failed: boolean }>({
    org: null,
    view: null,
    failed: false,
  });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const at = ++latest.current;
    const org = orgInView();
    const view = await roleRequest<T>(path).catch(() => null);
    if (at !== latest.current) return;
    setRead((was) => (view ? { org, view, failed: false } : { ...was, failed: true }));
  }, [path]);
  useEffect(() => {
    if (here && permissions) void reload();
    const seen = latest;
    return () => void seen.current++; // what is on its way is no page's any more
  }, [here, permissions, reload]);
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && void reload();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [reload]);
  const view = read.org === here ? read.view : null;
  return { view, failed: read.failed && !view, reload };
}
