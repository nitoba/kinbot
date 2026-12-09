import { createIcon } from "./create-icon";

/** Click */
export const MousePointerClickIcon = /* @__PURE__ */ createIcon(
  "mouse-pointer-click",
  "MousePointerClickIcon",
  () => (
    <>
      <path
        d="M8.6 9.92L8.6 19.02Q8.6 20.12 9.41 19.37L10.33 18.51Q11.62 17.31 12.42 18.88L13.29 20.58Q13.78 21.56 14.79 21.12L14.93 21.06Q15.94 20.62 15.44 19.65L14.59 18.01Q13.78 16.45 15.54 16.39L16.86 16.34Q17.96 16.3 17.11 15.6L9.62 9.44Q8.6 8.6 8.6 9.92z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.6 5.4V3.8"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M5.4 8.6H3.8"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M6.3 6.3L5.2 5.2"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [1, -0.3],
);
