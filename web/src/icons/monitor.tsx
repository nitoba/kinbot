import { createIcon } from "./create-icon";

/** Monitor */
export const MonitorIcon = /* @__PURE__ */ createIcon("monitor", "MonitorIcon", () => (
  <>
    <rect
      x="2"
      y="3"
      width="20"
      height="14.4"
      rx="5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="5.2"
      y="6.2"
      width="13.6"
      height="8.2"
      rx="2.4"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M12 17.4L12 19.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M7.6 20.6L16.4 20.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
