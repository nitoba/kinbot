// (#302) The routes behind a reply's link cards. The caller has already checked the person is signed in; no bot has a tool for
// these. With previews off (Settings › Appearance) both answer 404 and nothing is fetched.
//   GET /api/link-preview?url=...         { url, site, title, description, image } or 404 (refused, unreachable, nothing to show)
//   GET /api/link-preview/image?url=...   the link's picture, drawn again here as WebP, or 404
import type { IncomingMessage, ServerResponse } from "node:http";
import type { createLinkPreviews } from "./link-preview.mts";

export function createLinkPreviewRoutes({
  previews,
  enabled,
  send,
}: {
  previews: Pick<ReturnType<typeof createLinkPreviews>, "preview" | "image">;
  /** Settings › Appearance › Link previews. Read on every request, so turning it off stops the next fetch. */
  enabled: () => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const p = url.pathname;
      if ((p !== "/api/link-preview" && p !== "/api/link-preview/image") || req.method !== "GET") return false;
      if (!(await enabled())) {
        send(res, 404, { error: "Link previews are off" }, { "cache-control": "no-store" });
        return true;
      }
      const link = url.searchParams.get("url");
      if (p === "/api/link-preview") {
        const preview = await previews.preview(link);
        if (!preview) send(res, 404, { error: "No preview" }, { "cache-control": "private, max-age=600" });
        else send(res, 200, preview, { "cache-control": "private, max-age=3600" });
        return true;
      }
      const image = await previews.image(link);
      if (!image) send(res, 404, { error: "No picture" }, { "cache-control": "private, max-age=600" });
      else
        send(res, 200, image, {
          "content-type": "image/webp",
          "cache-control": "private, max-age=21600",
          "content-security-policy": "default-src 'none'",
          "x-content-type-options": "nosniff",
        });
      return true;
    },
  };
}
