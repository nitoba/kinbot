import { createIcon } from "./create-icon";

/** Phone */
export const SmartphoneIcon = /* @__PURE__ */ createIcon("smartphone", "SmartphoneIcon", () => (
  <>
    <rect
      x="5.5"
      y="2"
      width="13"
      height="20"
      rx="4.2"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M9.7 2H14.3A4.2 4.2 0 0 1 18.5 6.2V17.8A4.2 4.2 0 0 1 14.3 22H9.7A4.2 4.2 0 0 1 5.5 17.8V6.2A4.2 4.2 0 0 1 9.7 2zM10.1 4.8H13.9A1.8 1.8 0 0 1 15.7 6.6V17.4A1.8 1.8 0 0 1 13.9 19.2H10.1A1.8 1.8 0 0 1 8.3 17.4V6.6A1.8 1.8 0 0 1 10.1 4.8z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
