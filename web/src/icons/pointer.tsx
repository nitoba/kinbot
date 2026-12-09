import { createIcon } from "./create-icon";

/** Hand pointer */
export const PointerIcon = /* @__PURE__ */ createIcon(
  "pointer",
  "PointerIcon",
  () => (
    <>
      <rect
        x="5.6"
        y="11"
        width="14.8"
        height="11"
        rx="4.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="8.4"
        y="2.4"
        width="3.8"
        height="13.4"
        rx="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="12.6"
        y="9.6"
        width="3.4"
        height="6.2"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="16.2"
        y="10.6"
        width="3.2"
        height="5.2"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M3.8 13.8L6.2 16.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.7, -1],
);
