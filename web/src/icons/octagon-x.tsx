import { createIcon } from "./create-icon";

/** Stop */
export const OctagonXIcon = /* @__PURE__ */ createIcon("octagon-x", "OctagonXIcon", () => (
  <>
    <path
      d="M9.56 2L14.44 2Q16.14 2 17.34 3.2L20.8 6.66Q22 7.86 22 9.56L22 14.44Q22 16.14 20.8 17.34L17.34 20.8Q16.14 22 14.44 22L9.56 22Q7.86 22 6.66 20.8L3.2 17.34Q2 16.14 2 14.44L2 9.56Q2 7.86 3.2 6.66L6.66 3.2Q7.86 2 9.56 2z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M8.6 8.6L15.4 15.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M15.4 8.6L8.6 15.4"
      fill="none"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
