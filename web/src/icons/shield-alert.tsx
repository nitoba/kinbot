import { createIcon } from "./create-icon";

/** Shield alert */
export const ShieldAlertIcon = /* @__PURE__ */ createIcon(
  "shield-alert",
  "ShieldAlertIcon",
  () => (
    <>
      <path
        d="M13.69 3.23L18.35 4.96Q20.6 5.8 20.6 8.2L20.6 9.1Q20.6 12.4 16.3 16.9L13.52 19.81Q12 21.4 10.48 19.81L7.7 16.9Q3.4 12.4 3.4 9.1L3.4 8.2Q3.4 5.8 5.65 4.96L10.31 3.23Q12 2.6 13.69 3.23z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.5 4.46L17.14 5.83Q19.2 6.6 19.2 8.8L19.2 9.4Q19.2 12.2 15.6 16.2L13.34 18.71Q12 20.2 10.66 18.71L8.4 16.2Q4.8 12.2 4.8 9.4L4.8 8.8Q4.8 6.6 6.86 5.83L10.5 4.46Q12 3.9 13.5 4.46z"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 7.8V11.8"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="15.2"
        r="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.6],
);
