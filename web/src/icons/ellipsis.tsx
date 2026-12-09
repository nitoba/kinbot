import { createIcon } from "./create-icon";

/** More */
export const EllipsisIcon = /* @__PURE__ */ createIcon("ellipsis", "EllipsisIcon", () => (
  <>
    <rect
      x="2"
      y="6.5"
      width="20"
      height="11"
      rx="5.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <circle
      cx="6.6"
      cy="12"
      r="1.9"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="12"
      cy="12"
      r="1.9"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="17.4"
      cy="12"
      r="1.9"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
