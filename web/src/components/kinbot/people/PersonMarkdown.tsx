// A bot's reply as a person reads it (organizations stage 2): Markdown like everywhere else, but nothing in it makes the person's
// browser call another site. An image is drawn only when it is one of the room's own files (`/api/rooms/:id/files/:key`, served
// by this app with the person's session); any other image is a plain link the person may choose to open, never fetched by itself.
// Links keep the app's own rule (safeUrl.ts): no `javascript:`, `data:` or other unsafe protocol.
import type { ComponentPropsWithoutRef } from "react";
import type { ExtraProps } from "streamdown";
import { defaultUrlTransform } from "../../../lib/safeUrl";
import { RichMarkdown } from "../../RichMarkdown";

const ROOM_FILE = /^\/api\/rooms\/[A-Za-z0-9_-]{1,64}\/files\/[0-9a-f]{32}$/;

/** Whether an image address is one of a room's own files on this app's origin (and nothing else: no other path, host or protocol). */
export function isRoomFileImage(src: string, base = globalThis.location?.href ?? "http://localhost/"): boolean {
  try {
    const url = new URL(src, base);
    return url.origin === new URL(base).origin && ROOM_FILE.test(url.pathname) && !url.search && !url.hash;
  } catch {
    return false;
  }
}

function PersonImage({ src, alt, title }: ComponentPropsWithoutRef<"img"> & ExtraProps) {
  if (typeof src !== "string" || !src) return null;
  if (isRoomFileImage(src)) return <img src={src} alt={alt ?? ""} title={title} loading="lazy" />;
  return (
    <a href={src} target="_blank" rel="noreferrer noopener nofollow" data-remote-image="">
      {alt || src}
    </a>
  );
}

const COMPONENTS = { img: PersonImage };
/** No thread or `bot:` links (a person's page has no thread to open): the safe protocols alone. */
const personUrl = (url: string) => defaultUrlTransform(url);

export function PersonMarkdown({ children, streaming }: { children: string; streaming?: boolean }) {
  return (
    <RichMarkdown components={COMPONENTS} urlTransform={personUrl} {...(streaming ? { streaming } : {})}>
      {children}
    </RichMarkdown>
  );
}
