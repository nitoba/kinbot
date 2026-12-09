import { createIcon } from "./create-icon";

/** Database */
export const DatabaseIcon = /* @__PURE__ */ createIcon("database", "DatabaseIcon", () => (
  <>
    <path
      d="M3 6C3 4 7 2.6 12 2.6C17 2.6 21 4 21 6L21 18C21 20 17 21.4 12 21.4C7 21.4 3 20 3 18Z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <ellipse
      cx="12"
      cy="6"
      rx="9"
      ry="3.4"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4.8 12.2C6.6 13.6 9.1 14.2 12 14.2C14.9 14.2 17.4 13.6 19.2 12.2"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4.8 17.2C6.6 18.6 9.1 19.2 12 19.2C14.9 19.2 17.4 18.6 19.2 17.2"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
