import { createIcon } from "./create-icon";

/** Delete */
export const TrashIcon = /* @__PURE__ */ createIcon("trash", "TrashIcon", () => (
  <>
    <path
      d="M5 8h14l-.9 10.6A3.8 3.8 0 0 1 14.3 22H9.7a3.8 3.8 0 0 1-3.8-3.4z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="3"
      y="4.6"
      width="18"
      height="3.4"
      rx="1.7"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="8.6"
      y="2"
      width="6.8"
      height="4.4"
      rx="2.2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M10 12v5"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M14 12v5"
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
