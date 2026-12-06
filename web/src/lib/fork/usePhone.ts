// fork: whether the conversation is drawn for a phone: the same query Chat.tsx's composer uses (MOBILE_CHAT_QUERY), so the
// header, the composer and the work log agree on what a phone is.
import { useEffect, useState } from "react";
import { MOBILE_CHAT_QUERY } from "../chatBehavior";

export function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia?.(MOBILE_CHAT_QUERY).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(MOBILE_CHAT_QUERY);
    if (!media) return;
    const update = () => setPhone(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return phone;
}
