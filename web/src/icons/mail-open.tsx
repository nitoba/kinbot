import { createIcon } from "./create-icon";

/** Opened mail */
export const MailOpenIcon = /* @__PURE__ */ createIcon(
  "mail-open",
  "MailOpenIcon",
  () => (
    <>
      <path
        d="M4.16 8.74L9.36 4.54Q12 2.4 14.64 4.54L19.84 8.74Q21.4 10 19.4 10L4.6 10Q2.6 10 4.16 8.74z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="2"
        y="9"
        width="20"
        height="13"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M5.6 12.6L12 17.4L18.4 12.6"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.3],
);
