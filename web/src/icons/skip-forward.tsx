import { createIcon } from "./create-icon";

/** Skip */
export const SkipForwardIcon = /* @__PURE__ */ createIcon("skip-forward", "SkipForwardIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M8.55 8.26L13.05 11.14Q14.4 12 13.05 12.86L8.55 15.74Q7.2 16.6 7.2 15L7.2 9Q7.2 7.4 8.55 8.26z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M17.2 8V16"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
