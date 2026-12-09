import { createIcon } from "./create-icon";

/** Globe */
export const GlobeIcon = /* @__PURE__ */ createIcon("globe", "GlobeIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="10"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0zM4.3 12a7.7 7.7 0 1 1 15.4 0a7.7 7.7 0 1 1 -15.4 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M7.6 12a4.4 8.4 0 1 0 8.8 0a4.4 8.4 0 1 0 -8.8 0zM9.9 12a2.1 6.2 0 1 0 4.2 0a2.1 6.2 0 1 0 -4.2 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M5.6 12L18.4 12"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
