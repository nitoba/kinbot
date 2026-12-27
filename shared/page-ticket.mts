// (#245) What the browser loads by itself, so with no header: these addresses, and no other, may carry the read ticket in
// place of the page's key. The page adds it only to them, and the gateway takes it only on them. Nothing here tells a
// secret, changes anything, or is a page a bot wrote (T3's signed files never carry one).

/** Where a ticket rides in an address. */
export const TICKET_PARAM = "kinbot_ticket";

const T3 = "/t3/(?:environments/[^/]+/)?api/";
const ROUTES = [
  "/api/bots/[^/]+/avatar\\.png", // a bot's picture, its photo, and the notification's white mark
  "/api/bots/[^/]+/badge\\.png",
  "/api/bots/[^/]+/avatar/[0-9a-f]{64}\\.png",
  "/api/push/badge\\.png",
  "/api/site-icon",
  "/api/thread-link", // where a conversation is: it answers a redirect
  "/api/rooms/[^/]+/folder/file", // a file of a room's project folder, at an address signed for it alone, for an hour
  `${T3}preview-stream/download`, // a file the shared browser downloaded
  `${T3}device-hub/vendor/serve-(?:sim|emu)/helper/[^/]+/stream\\.mjpeg`, // a phone's screen
];
const TAKES_TICKET = new RegExp(`^(?:${ROUTES.join("|")})$`);

/** Whether this path may carry a ticket. One with an encoded slash or dots could reach another, so it may not. */
export const takesTicket = (pathname: string) => TAKES_TICKET.test(pathname) && !/%2f|%5c|%2e/i.test(pathname);
