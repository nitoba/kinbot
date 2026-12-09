import { createIcon } from "./create-icon";

/** Network */
export const NetworkIcon = /* @__PURE__ */ createIcon(
  "network",
  "NetworkIcon",
  () => (
    <>
      <path
        d="M6 15.4V12.2H18V15.4"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 8.6L12 12.2"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="8.4"
        y="2.6"
        width="7.2"
        height="6.2"
        rx="2.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="2.4"
        y="15.2"
        width="7.2"
        height="6.2"
        rx="2.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="14.4"
        y="15.2"
        width="7.2"
        height="6.2"
        rx="2.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.8],
);
