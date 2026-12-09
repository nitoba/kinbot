import { createIcon } from "./create-icon";

/** Needs you */
export const HandIcon = /* @__PURE__ */ createIcon(
  "hand",
  "HandIcon",
  () => (
    <>
      <path
        d="M5.5 10h13.5v5a7 7 0 0 1-7 7h-.5a6 6 0 0 1-6-6z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="5.6"
        y="6"
        width="3.4"
        height="8.5"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="9.3"
        y="2.6"
        width="3.4"
        height="11"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="13"
        y="3.4"
        width="3.4"
        height="10.2"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="16.7"
        y="6.6"
        width="3.2"
        height="7.6"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M3.8 12.4l3.2 3.2"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [1.0, -0.6],
);
