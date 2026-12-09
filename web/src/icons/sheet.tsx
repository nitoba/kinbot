import { createIcon } from "./create-icon";

/** Spreadsheet */
export const SheetIcon = /* @__PURE__ */ createIcon("sheet", "SheetIcon", () => (
  <>
    <rect
      x="3"
      y="3"
      width="18"
      height="18"
      rx="5.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M3 9.4V8.5A5.5 5.5 0 0 1 8.5 3h7A5.5 5.5 0 0 1 21 8.5v.9z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4.6 14.6H19.4"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M9.4 9.4V19.4"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M14.6 9.4V19.4"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
