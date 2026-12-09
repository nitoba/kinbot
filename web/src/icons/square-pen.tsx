import { createIcon } from "./create-icon";

/** Edit note */
export const SquarePenIcon = /* @__PURE__ */ createIcon(
  "square-pen",
  "SquarePenIcon",
  () => (
    <>
      <rect
        x="4.4"
        y="7"
        width="13.8"
        height="13.4"
        rx="4.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M9.6 7H8.6a4.2 4.2 0 0 0-4.2 4.2v5.2a4 4 0 0 0 4 4h6.8a3 3 0 0 0 3-3V15.4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M16.81 4.71L16.95 4.57Q18.09 3.44 19.22 4.57L20.63 5.98Q21.76 7.11 20.63 8.25L20.49 8.39Q19.36 9.52 18.23 8.39L16.81 6.97Q15.68 5.84 16.81 4.71z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M9.79 14.93L10.67 11.76Q11.01 10.51 11.93 9.59L13.91 7.61Q14.83 6.69 15.75 7.61L17.59 9.45Q18.51 10.37 17.59 11.29L15.61 13.27Q14.69 14.19 13.44 14.53L10.27 15.41Q9.6 15.6 9.79 14.93z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.3],
);
