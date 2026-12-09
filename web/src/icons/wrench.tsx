import { createIcon } from "./create-icon";

/** Wrench */
export const WrenchIcon = /* @__PURE__ */ createIcon(
  "wrench",
  "WrenchIcon",
  () => (
    <>
      <path
        d="M5.35 15.39L11.15 9.6Q12.78 7.97 14.4 9.6L14.4 9.6Q16.03 11.22 14.4 12.85L8.61 18.65Q6.98 20.27 5.35 18.65L5.35 18.65Q3.73 17.02 5.35 15.39z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M11.29 5.35L13.27 3.37Q14.26 2.38 15.25 3.37L16.03 4.15Q16.6 4.72 16.03 5.28L15.18 6.13Q14.62 6.7 15.18 7.26L16.74 8.82Q17.3 9.38 17.87 8.82L18.72 7.97Q19.28 7.4 19.85 7.97L20.63 8.75Q21.62 9.74 20.63 10.73L18.65 12.71Q17.37 13.98 16.1 12.71L11.29 7.9Q10.02 6.63 11.29 5.35z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="7.192"
        cy="16.808"
        r="1"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
    </>
  ),
  [-0.8, 0.7],
);
