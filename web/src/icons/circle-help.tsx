import { createIcon } from "./create-icon";

/** Help */
export const CircleHelpIcon = /* @__PURE__ */ createIcon("circle-help", "CircleHelpIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M9.4 9.6a2.6 2.6 0 0 1 5.2 0c0 1.5-1.3 2-2 2.7-.4.4-.6.9-.6 1.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="12"
      cy="17.4"
      r="1.5"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
