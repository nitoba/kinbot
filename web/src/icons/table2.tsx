import { createIcon } from "./create-icon";

/** Table */
export const Table2Icon = /* @__PURE__ */ createIcon("table2", "Table2Icon", () => (
  <>
    <rect
      x="2.5"
      y="3.5"
      width="19"
      height="17"
      rx="5.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M2.5 9.4V9A5.5 5.5 0 0 1 8 3.5h8A5.5 5.5 0 0 1 21.5 9v.4z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M9.4 9.4V19.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M4.4 14.8H19.6"
      fill="none"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
