import { createIcon } from "./create-icon";

/** Card */
export const CreditCardIcon = /* @__PURE__ */ createIcon("credit-card", "CreditCardIcon", () => (
  <>
    <rect
      x="2"
      y="4.5"
      width="20"
      height="15"
      rx="5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="2"
      y="9"
      width="20"
      height="3.4"
      rx="0"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M6.4 16H10.8"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
