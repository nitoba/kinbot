import { createIcon } from "./create-icon";

/** Pick color */
export const PipetteIcon = /* @__PURE__ */ createIcon(
  "pipette",
  "PipetteIcon",
  () => (
    <>
      <circle
        cx="17.94"
        cy="6.06"
        r="3.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12.42 5.64L12.42 5.64Q13.27 4.79 14.19 5.71L18.29 9.81Q19.21 10.73 18.36 11.58L18.36 11.58Q17.52 12.42 16.6 11.51L12.49 7.4Q11.58 6.48 12.42 5.64z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M8.39 11.79L11.79 8.39Q12.64 7.55 13.48 8.39L15.61 10.52Q16.45 11.36 15.61 12.21L12.21 15.61Q11.36 16.45 10.52 15.61L8.39 13.48Q7.55 12.64 8.39 11.79z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M9.6 14.4L5.21 18.79"
        fill="none"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.9, 1.4],
);
