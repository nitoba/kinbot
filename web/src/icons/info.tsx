import { createIcon } from "./create-icon";

/** Info */
export const InfoIcon = /* @__PURE__ */ createIcon("info", "InfoIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <circle
      cx="12"
      cy="7.7"
      r="1.7"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M12 11.2L12 16.6"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
