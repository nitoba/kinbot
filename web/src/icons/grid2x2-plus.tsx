import { createIcon } from "./create-icon";

/** Add widget */
export const Grid2x2PlusIcon = /* @__PURE__ */ createIcon(
  "grid2x2-plus",
  "Grid2x2PlusIcon",
  () => (
    <>
      <rect
        x="3"
        y="3"
        width="8.2"
        height="8.2"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="12.8"
        y="3"
        width="8.2"
        height="8.2"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="3"
        y="12.8"
        width="8.2"
        height="8.2"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M14.2 17.4L20.6 17.4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M17.4 14.2L17.4 20.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.5, 0],
);
