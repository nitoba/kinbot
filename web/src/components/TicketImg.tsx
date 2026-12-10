import { useEffect, useRef, useState, type ComponentProps } from "react";
import { freshTicket, onTicket, withTicket } from "../lib/pageKey";

/**
 * (#245) A picture of this app's own, whose address carries the page's read ticket. The ticket of an app left open for days
 * ends, or dies with a new password: a picture that fails is asked for again with a new one before it counts as broken, and
 * once broken, again whenever the ticket changes or the network comes back. `src` is null while it is broken.
 */
export function usePicture(url: string | null | undefined) {
  const [shown, setShown] = useState({ url, src: withTicket(url) ?? null });
  let src = shown.src;
  if (shown.url !== url) setShown({ url, src: (src = withTicket(url) ?? null) });
  const broken = Boolean(url) && src === null;

  useEffect(() => {
    if (!broken) return;
    const again = () => setShown({ url, src: withTicket(url) ?? null });
    const stop = onTicket(again);
    window.addEventListener("online", again);
    return () => {
      stop();
      window.removeEventListener("online", again);
    };
  }, [broken, url]);

  const onError = () => {
    if (!url) return;
    void freshTicket().then(() => {
      const next = withTicket(url);
      // The same address failed: it isn't the ticket.
      setShown((now) => (now.url !== url || now.src !== src ? now : { url, src: next === src ? null : next }));
    });
  };
  return { src, onError };
}

/** An <img> of one. `onBroken`: it didn't load, with a live ticket too. */
export function TicketImg({
  src: url,
  onBroken,
  ...props
}: { src: string; onBroken?: () => void } & Omit<ComponentProps<"img">, "src" | "onError">) {
  const { src, onError } = usePicture(url);
  const broken = src === null;
  const told = useRef(false);
  useEffect(() => {
    if (broken && !told.current) onBroken?.(); // once, whichever render brought the handler
    told.current = broken;
  }, [broken, onBroken]);
  return broken ? null : <img {...props} src={src} onError={onError} />;
}
