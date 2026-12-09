import { createIcon } from "./create-icon";

/** Hammer */
export const HammerIcon = /* @__PURE__ */ createIcon(
  "hammer",
  "HammerIcon",
  () => (
    <>
      <path
        d="M4.36 16.67L5.49 15.54Q6.7 14.33 7.9 15.54L8.46 16.1Q9.67 17.3 8.46 18.51L7.33 19.64Q6.13 20.84 4.93 19.64L4.36 19.07Q3.16 17.87 4.36 16.67z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M7.62 14.12L11.43 10.3Q12.14 9.6 12.85 10.3L13.7 11.15Q14.4 11.86 13.7 12.57L9.88 16.38Q9.17 17.09 8.46 16.38L7.62 15.54Q6.91 14.83 7.62 14.12z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M9.74 5.21L11.01 3.94Q12.28 2.67 13.56 3.94L20.06 10.44Q21.33 11.72 20.06 12.99L18.79 14.26Q17.52 15.54 16.24 14.26L9.74 7.76Q8.46 6.48 9.74 5.21z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.4],
);
