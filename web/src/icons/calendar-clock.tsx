import { createIcon } from "./create-icon";

/** Scheduled */
export const CalendarClockIcon = /* @__PURE__ */ createIcon(
  "calendar-clock",
  "CalendarClockIcon",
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
        d="M13.65 17.8a4.1 4.1 0 1 0 8.2 0a4.1 4.1 0 1 0 -8.2 0zM15.55 17.8a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="17.05"
        y="16.1"
        width="1.4"
        height="2.6"
        rx="0.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="17.05"
        y="17.4"
        width="2.6"
        height="1.4"
        rx="0.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
