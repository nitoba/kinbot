import { createIcon } from "./create-icon";

/** Route */
export const RouteIcon = /* @__PURE__ */ createIcon("route", "RouteIcon", () => (
  <>
    <path
      d="M9.8 18.2H15a3.05 3.05 0 0 0 0-6.1H9a3.05 3.05 0 0 1 0-6.1H14.2"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="6"
      cy="18.2"
      r="2.3"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M2.2 18.2a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0zM4.3 18.2a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="18"
      cy="6"
      r="2.3"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M14.2 6a3.8 3.8 0 1 0 7.6 0a3.8 3.8 0 1 0 -7.6 0zM16.3 6a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
