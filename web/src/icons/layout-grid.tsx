import { createIcon } from "./create-icon";

/** Grid layout */
export const LayoutGridIcon = /* @__PURE__ */ createIcon("layout-grid", "LayoutGridIcon", () => (
  <>
    <rect
      x="3"
      y="3"
      width="8.2"
      height="8.2"
      rx="3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="12.8"
      y="3"
      width="8.2"
      height="8.2"
      rx="3"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="3"
      y="12.8"
      width="8.2"
      height="8.2"
      rx="3"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="12.8"
      y="12.8"
      width="8.2"
      height="8.2"
      rx="3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
