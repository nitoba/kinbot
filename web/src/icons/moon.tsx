import { createIcon } from "./create-icon";

/** Moon */
export const MoonIcon = /* @__PURE__ */ createIcon(
  "moon",
  "MoonIcon",
  () => (
    <>
      <circle
        cx="11.6"
        cy="12.2"
        r="9.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M20.98 14.25A9.6 9.6 0 1 1 10.55 2.66A7.8 7.8 0 1 0 20.98 14.25Z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.4, -0.2],
);
