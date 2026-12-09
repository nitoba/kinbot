import { createIcon } from "./create-icon";

/** Place */
export const MapPinIcon = /* @__PURE__ */ createIcon(
  "map-pin",
  "MapPinIcon",
  () => (
    <>
      <ellipse
        cx="12"
        cy="20.2"
        rx="5.6"
        ry="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12 20.2C7.4 15.6 4.4 12.8 4.4 9.6a7.6 7.6 0 0 1 15.2 0C19.6 12.8 16.6 15.6 12 20.2z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="9.6"
        r="2.9"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
    </>
  ),
  [0, 0.4],
);
