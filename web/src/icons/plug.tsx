import { createIcon } from "./create-icon";

/** Plug */
export const PlugIcon = /* @__PURE__ */ createIcon(
  "plug",
  "PlugIcon",
  () => (
    <>
      <rect
        x="5"
        y="8"
        width="14"
        height="8.6"
        rx="4.3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="5"
        y="10.4"
        width="14"
        height="3"
        rx="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="8.4"
        y="2.2"
        width="3"
        height="7.4"
        rx="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="12.6"
        y="2.2"
        width="3"
        height="7.4"
        rx="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 15.4V20.5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.2],
);
