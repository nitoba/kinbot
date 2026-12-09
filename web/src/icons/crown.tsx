import { createIcon } from "./create-icon";

/** Owner */
export const CrownIcon = /* @__PURE__ */ createIcon(
  "crown",
  "CrownIcon",
  () => (
    <>
      <path
        d="M3.49 10.18Q3.2 8.4 4.45 9.7L6.55 11.9Q7.8 13.2 8.75 11.67L11.05 7.93Q12 6.4 12.95 7.93L15.25 11.67Q16.2 13.2 17.45 11.9L19.55 9.7Q20.8 8.4 20.51 10.18L19.29 17.62Q19 19.4 17.2 19.4L6.8 19.4Q5 19.4 4.71 17.62z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="4.6"
        y="16.6"
        width="14.8"
        height="4.6"
        rx="2.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="4"
        cy="6.8"
        r="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="4.6"
        r="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="20"
        cy="6.8"
        r="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.6],
);
