import { renderSVG } from "uqr";
import { t } from "../lib/i18n";

export function QrCode({ url, className }: { url: string; className: string }) {
  // uqr draws the modules locally, including the four-module white quiet zone.
  return (
    <div
      role="img"
      aria-label={t("qr.label", { url })}
      className={`shrink-0 overflow-hidden rounded-xl bg-white [&>svg]:size-full [&>svg]:[shape-rendering:crispEdges] ${className}`}
      dangerouslySetInnerHTML={{ __html: renderSVG(url, { border: 4 }) }}
    />
  );
}
