// What a gateway that stays closed answers (gateway.mts `answerClosed`): the page a browser opens, in plain words and in the
// person's language, and the JSON the app's own requests get. Nothing in it comes from a file a bot could have written.
import type http from "node:http";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { resolveLocale, translate, type MessageKey } from "../shared/i18n/index.mts";

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The command that turns isolation off, from the computer's own terminal. */
export const ISOLATION_OFF = `${CLI_NAME} isolation off`;

type Closed = {
  /** The page's lines: a title, what happened, what to do. */
  title: MessageKey;
  text: MessageKey;
  how: MessageKey;
  /** What was found, as the log has it. */
  found?: string;
  /** Commands to copy, each under its own line of text. */
  commands?: { lead: MessageKey; command: string }[];
  /** The JSON the app's requests get. */
  json: Record<string, unknown>;
};

const wantsPage = (req: http.IncomingMessage) =>
  !/^\/(api|t3|mcp)(\/|$)/.test(req.url ?? "/") && Boolean(req.headers.accept?.includes("text/html"));

/** Answers `req` with the closed page or its JSON, 503 either way. */
export function answerClosedPage(req: http.IncomingMessage, res: http.ServerResponse, closed: Closed) {
  if (!wantsPage(req)) {
    res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
    return void res.end(JSON.stringify(closed.json));
  }
  const locale = resolveLocale(null, req.headers["accept-language"]?.split(",")[0]);
  const line = (key: MessageKey) => escape(translate(locale, key));
  const box = "display:flex;gap:8px;align-items:center;margin:6px 0 14px";
  const code =
    "flex:1;padding:8px 10px;border-radius:8px;background:#8882;font:13px/1.4 ui-monospace,monospace;overflow-wrap:anywhere";
  const commands = (closed.commands ?? [])
    .map(
      ({ lead, command }) =>
        `<p>${line(lead)}<div style="${box}"><code style="${code}">${escape(command)}</code><button type="button" data-copy="${escape(command)}">${line("account.copy")}</button></div>`,
    )
    .join("");
  const found = closed.found
    ? `<details><summary>${line("closed.found")}</summary><p style="${code}">${escape(closed.found)}</p></details>`
    : "";
  const copied = JSON.stringify(translate(locale, "account.copied"));
  res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${PRODUCT_NAME}</title><body style="font:16px/1.5 system-ui;max-width:34em;margin:15vh auto;padding:0 20px;color-scheme:light dark"><h1 style="font-size:22px">${line(closed.title)}</h1><p>${line(closed.text)}<p>${line(closed.how)}${commands}${found}` +
      `<script>for(const b of document.querySelectorAll("[data-copy]"))b.onclick=()=>navigator.clipboard.writeText(b.dataset.copy).then(()=>{b.textContent=${copied.replaceAll("<", "\\u003c")}},()=>{})</script>`,
  );
}
