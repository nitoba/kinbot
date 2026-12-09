import { createIcon } from "./create-icon";

/** Server off */
export const ServerOffIcon = /* @__PURE__ */ createIcon("server-off", "ServerOffIcon", () => (
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="8"
      rx="3.6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="3"
      y="13"
      width="18"
      height="8"
      rx="3.6"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="12.2"
      y="5.7"
      width="5.6"
      height="2.6"
      rx="1.3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <circle
      cx="6.6"
      cy="17"
      r="1.5"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="9.6"
      y="15.7"
      width="3.4"
      height="2.6"
      rx="1.3"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4 4L20 20"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
