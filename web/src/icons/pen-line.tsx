import { createIcon } from "./create-icon";

/** Write */
export const PenLineIcon = /* @__PURE__ */ createIcon(
  "pen-line",
  "PenLineIcon",
  () => (
    <>
      <path
        d="M12.41 4.63L12.72 4.32Q13.85 3.19 14.98 4.32L16.68 6.02Q17.81 7.15 16.68 8.28L16.37 8.59Q15.24 9.72 14.11 8.59L12.41 6.89Q11.28 5.76 12.41 4.63z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.95 15.52L5.65 12.38Q5.93 11.11 6.85 10.19L9.44 7.6Q10.36 6.68 11.28 7.6L13.4 9.72Q14.32 10.64 13.4 11.56L10.81 14.15Q9.89 15.07 8.62 15.35L5.48 16.05Q4.8 16.2 4.95 15.52z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10.2 20.4H19"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.7, -1.2],
);
