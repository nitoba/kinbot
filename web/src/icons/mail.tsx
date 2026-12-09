import { createIcon } from "./create-icon";

/** Mail */
export const MailIcon = /* @__PURE__ */ createIcon("mail", "MailIcon", () => (
  <>
    <rect
      x="2"
      y="4"
      width="20"
      height="16"
      rx="5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M7 4h10a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5zM7.4 6.4a2.6 2.6 0 0 0-2.6 2.6v6a2.6 2.6 0 0 0 2.6 2.6h9.2a2.6 2.6 0 0 0 2.6-2.6V9a2.6 2.6 0 0 0-2.6-2.6z"
      stroke="none"
      fillRule="evenodd"
      clipRule="evenodd"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M5.4 8.6L12 13.8L18.6 8.6"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
