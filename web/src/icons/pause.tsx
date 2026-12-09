import { createIcon } from "./create-icon";

/** Pause */
export const PauseIcon = /* @__PURE__ */ createIcon("pause", "PauseIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="7.4"
      y="7"
      width="3.5"
      height="10"
      rx="1.75"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="13.1"
      y="7"
      width="3.5"
      height="10"
      rx="1.75"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
