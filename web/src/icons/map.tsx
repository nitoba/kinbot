import { createIcon } from "./create-icon";

/** Map */
export const MapIcon = /* @__PURE__ */ createIcon(
  "map",
  "MapIcon",
  () => (
    <>
      <path
        d="M4.8 5.4L6.28 4.87Q7.6 4.4 7.6 5.8L7.6 16.8Q7.6 18.2 6.28 18.67L4.8 19.2Q2 20.2 2 17.23L2 9.37Q2 6.4 4.8 5.4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M10.52 4.87L13.48 5.93Q14.8 6.4 14.8 7.8L14.8 18.8Q14.8 20.2 13.48 19.73L10.52 18.67Q9.2 18.2 9.2 16.8L9.2 5.8Q9.2 4.4 10.52 4.87z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="12.8"
        r="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M17.72 5.93L19.2 5.4Q22 4.4 22 7.37L22 15.23Q22 18.2 19.2 19.2L17.72 19.73Q16.4 20.2 16.4 18.8L16.4 7.8Q16.4 6.4 17.72 5.93z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
