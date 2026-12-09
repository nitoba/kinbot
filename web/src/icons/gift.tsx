import { createIcon } from "./create-icon";

/** Gift */
export const GiftIcon = /* @__PURE__ */ createIcon(
  "gift",
  "GiftIcon",
  () => (
    <>
      <rect
        x="4"
        y="10"
        width="16"
        height="12"
        rx="4.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="2.5"
        y="7"
        width="19"
        height="4.4"
        rx="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 11.6V20.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="8.8"
        cy="4.8"
        r="2.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="15.2"
        cy="4.8"
        r="2.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.5],
);
