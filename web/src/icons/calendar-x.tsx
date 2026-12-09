import { createIcon } from "./create-icon";

/** Cancelled */
export const CalendarXIcon = /* @__PURE__ */ createIcon(
  "calendar-x",
  "CalendarXIcon",
  () => (
    <>
      <rect
        x="2.5"
        y="4"
        width="19"
        height="17.5"
        rx="5.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M2.5 10v-.5A5.5 5.5 0 0 1 8 4h8a5.5 5.5 0 0 1 5.5 5.5V10z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="6.4"
        y="2"
        width="2.8"
        height="5"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="14.8"
        y="2"
        width="2.8"
        height="5"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="5.2"
        y="12.6"
        width="3"
        height="3"
        rx="1.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="5.2"
        y="17"
        width="3"
        height="3"
        rx="1.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M15.4 15.6l4.8 4.8"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M20.2 15.6l-4.8 4.8"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.2],
);
