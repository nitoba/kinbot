import { createIcon } from "./create-icon";

/** Bar chart */
export const ChartColumnIcon = /* @__PURE__ */ createIcon("chart-column", "ChartColumnIcon", () => (
  <>
    <rect
      x="2.5"
      y="2.5"
      width="19"
      height="19"
      rx="5.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="6"
      y="11.6"
      width="3"
      height="6.6"
      rx="1.5"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="10.5"
      y="7.2"
      width="3"
      height="11"
      rx="1.5"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="15"
      y="9.4"
      width="3"
      height="8.8"
      rx="1.5"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
