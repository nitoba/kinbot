import { createIcon } from "./create-icon";

/** Call */
export const PhoneIcon = /* @__PURE__ */ createIcon("phone", "PhoneIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M8.2 8.4Q8.2 15.8 15.6 15.8"
      fill="none"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="5.2"
      y="5.6"
      width="6.8"
      height="4.4"
      rx="2.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="14"
      y="12"
      width="4.4"
      height="6.8"
      rx="2.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
