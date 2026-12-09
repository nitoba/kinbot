import { createIcon } from "./create-icon";

/** Archive */
export const ArchiveIcon = /* @__PURE__ */ createIcon(
  "archive",
  "ArchiveIcon",
  () => (
    <>
      <rect
        x="3.5"
        y="8"
        width="17"
        height="14"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="2"
        y="3"
        width="20"
        height="6.6"
        rx="3.3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10 14.6h4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
