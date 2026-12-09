import { createIcon } from "./create-icon";

/** Blocked */
export const BanIcon = /* @__PURE__ */ createIcon("ban", "BanIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M2.5 12a9.5 9.5 0 1 0 19 0a9.5 9.5 0 1 0 -19 0zM5.2 12a6.8 6.8 0 1 0 13.6 0a6.8 6.8 0 1 0 -13.6 0z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M7.6 7.6l8.8 8.8"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
