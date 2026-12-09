import { createIcon } from "./create-icon";

/** Copy */
export const CopyIcon = /* @__PURE__ */ createIcon("copy", "CopyIcon", () => (
  <>
    <rect
      x="2.4"
      y="2.4"
      width="13.2"
      height="13.2"
      rx="4.6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="8.4"
      y="8.4"
      width="13.2"
      height="13.2"
      rx="4.6"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
