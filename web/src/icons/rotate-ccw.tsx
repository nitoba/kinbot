import { createIcon } from "./create-icon";

/** Rotate left */
export const RotateCcwIcon = /* @__PURE__ */ createIcon(
  "rotate-ccw",
  "RotateCcwIcon",
  () => (
    <>
      <circle
        cx="12"
        cy="13"
        r="5.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M6.02 16.45A6.9 6.9 0 1 0 6.35 9.04"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M5.64 5L6.35 9.04L10.39 8.33"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.2, -0.5],
);
