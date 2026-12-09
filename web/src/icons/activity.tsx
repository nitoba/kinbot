import { createIcon } from "./create-icon";

/** Activity */
export const ActivityIcon = /* @__PURE__ */ createIcon("activity", "ActivityIcon", () => (
  <>
    <rect
      x="2"
      y="4"
      width="20"
      height="16"
      rx="6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M5.4 12.4h2.8l2.2-5.2 3.6 9.6 2.2-4.4h2.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
