import { createIcon } from "./create-icon";

/** Home */
export const HomeIcon = /* @__PURE__ */ createIcon(
  "home",
  "HomeIcon",
  () => (
    <>
      <rect
        x="4"
        y="9"
        width="16"
        height="13"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M10.2 3.1a2.8 2.8 0 0 1 3.6 0l6.4 5.4c1.4 1.2.6 3.5-1.3 3.5H5.1c-1.9 0-2.7-2.3-1.3-3.5z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="9.8"
        y="15"
        width="4.4"
        height="7"
        rx="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.6],
);
