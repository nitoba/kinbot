// fork: whether the page is drawn for a phone: the same query App.tsx's Shell reads (MOBILE_LAYOUT_QUERY), for the onboarding.
import { useEffect, useState } from "react";
import { MOBILE_LAYOUT_QUERY } from "../layout";

export function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(MOBILE_LAYOUT_QUERY).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(MOBILE_LAYOUT_QUERY);
    if (!media) return;
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return narrow;
}

/** Whether the browser says it has a network. */
export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}
