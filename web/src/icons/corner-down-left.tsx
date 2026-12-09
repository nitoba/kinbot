import { createIcon } from "./create-icon";

/** Enter */
export const CornerDownLeftIcon = /* @__PURE__ */ createIcon(
  "corner-down-left",
  "CornerDownLeftIcon",
  () => (
    <>
      <path
        d="M19 5v6a4 4 0 0 1-4 4H5.5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10 10.5L5.5 15l4.5 4.5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.2, -0.7],
);
