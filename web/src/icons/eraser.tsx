import { createIcon } from "./create-icon";

/** Erase */
export const EraserIcon = /* @__PURE__ */ createIcon(
  "eraser",
  "EraserIcon",
  () => (
    <>
      <path
        d="M9 8.4Q8.43 7.83 9 7.26L12.25 4.01Q13.8 2.46 15.36 4.01L18.19 6.84Q19.74 8.4 18.19 9.95L14.94 13.2Q14.37 13.77 13.8 13.2z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.61 14.76Q3.06 13.2 4.61 11.65L7.86 8.4Q8.43 7.83 9 8.4L13.8 13.2Q14.37 13.77 13.8 14.34L10.55 17.59Q9 19.14 7.44 17.59z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M13 20.4h7.4"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.8, -0.6],
);
