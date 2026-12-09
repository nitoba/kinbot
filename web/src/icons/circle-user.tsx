import { createIcon } from "./create-icon";

/** Account */
export const CircleUserIcon = /* @__PURE__ */ createIcon("circle-user", "CircleUserIcon", () => (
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
      cy="9.4"
      r="3.1"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M6.4 18C7.1 15.6 9.3 14.4 12 14.4s4.9 1.2 5.6 3.6C16.4 19.4 14.4 20.2 12 20.2 9.6 20.2 7.6 19.4 6.4 18Z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
