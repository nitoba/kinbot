import { createIcon } from "./create-icon";

/** Shield off */
export const ShieldOffIcon = /* @__PURE__ */ createIcon(
  "shield-off",
  "ShieldOffIcon",
  () => (
    <>
      <path
        d="M13.69 3.23L18.35 4.96Q20.6 5.8 20.6 8.2L20.6 9.1Q20.6 12.4 16.3 16.9L13.52 19.81Q12 21.4 10.48 19.81L7.7 16.9Q3.4 12.4 3.4 9.1L3.4 8.2Q3.4 5.8 5.65 4.96L10.31 3.23Q12 2.6 13.69 3.23z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.3 18.9L12 20.2L4.8 12.2V10.4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10 4.4L12 3.9L19.2 6.6V12.2"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M4 4L20 20"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.3],
);
