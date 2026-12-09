import { createIcon } from "./create-icon";

/** Rotate right */
export const RotateCwIcon = /* @__PURE__ */ createIcon(
  "rotate-cw",
  "RotateCwIcon",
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
        d="M17.98 16.45A6.9 6.9 0 1 1 17.65 9.04"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M13.61 8.33L17.65 9.04L18.36 5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.2, -0.5],
);
