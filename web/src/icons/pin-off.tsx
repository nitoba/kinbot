import { createIcon } from "./create-icon";

/** Unpin */
export const PinOffIcon = /* @__PURE__ */ createIcon("pin-off", "PinOffIcon", () => (
  <>
    <path
      d="M8.32 11.15L12 7.47Q12.85 6.63 13.7 7.47L16.53 10.3Q17.37 11.15 16.53 12L12.85 15.68Q12 16.53 11.15 15.68L8.32 12.85Q7.47 12 8.32 11.15z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M12.64 4.86L13.2 4.29Q14.26 3.23 15.32 4.29L19.71 8.68Q20.77 9.74 19.71 10.8L19.14 11.36Q18.08 12.42 17.02 11.36L12.64 6.98Q11.58 5.92 12.64 4.86z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M5 11.36L5 11.36Q5.92 10.44 6.98 11.51L12.49 17.02Q13.56 18.08 12.64 19L12.64 19Q11.72 19.92 10.66 18.86L5.14 13.34Q4.08 12.28 5 11.36z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M7.9 16.1L4.5 19.5"
      fill="none"
      strokeWidth="2.6"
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
));
