import { createIcon } from "./create-icon";

/** Palette */
export const PaletteIcon = /* @__PURE__ */ createIcon(
  "palette",
  "PaletteIcon",
  () => (
    <>
      <path
        d="M12 2.2C6.4 2.2 2.2 6.4 2.2 11.8 2.2 17.4 6.6 21.8 12.2 21.8c1.6 0 2.6-1 2.6-2.3 0-1.6-1.4-2-1.4-3.4 0-1.4 1.1-2.2 2.6-2.2H18c2.2 0 3.8-1.6 3.8-3.8C21.8 6 17.6 2.2 12 2.2z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12 2.2C6.4 2.2 2.2 6.4 2.2 11.8 2.2 17.4 6.6 21.8 12.2 21.8c1.6 0 2.6-1 2.6-2.3 0-1.6-1.4-2-1.4-3.4 0-1.4 1.1-2.2 2.6-2.2H18c2.2 0 3.8-1.6 3.8-3.8C21.8 6 17.6 2.2 12 2.2z M12.00 4.94C7.97 4.94 4.94 7.97 4.94 11.86 4.94 15.89 8.11 19.06 12.14 19.06c1.15 0.00 1.87 -0.72 1.87 -1.66 0.00 -1.15 -1.01 -1.44 -1.01 -2.45 0.00 -1.01 0.79 -1.58 1.87 -1.58H16.32c1.58 0.00 2.74 -1.15 2.74 -2.74C19.06 7.68 16.03 4.94 12.00 4.94z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="8.6"
        cy="10.4"
        r="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="12"
        cy="7.4"
        r="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="15.6"
        cy="9.6"
        r="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.4],
);
