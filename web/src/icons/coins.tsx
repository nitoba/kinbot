import { createIcon } from "./create-icon";

/** Credits */
export const CoinsIcon = /* @__PURE__ */ createIcon(
  "coins",
  "CoinsIcon",
  () => (
    <>
      <circle
        cx="9"
        cy="15"
        r="7"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M8.4 8.8a6.8 6.8 0 1 0 13.6 0a6.8 6.8 0 1 0 -13.6 0zM12 8.8a3.2 3.2 0 1 0 6.4 0a3.2 3.2 0 1 0 -6.4 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.2],
);
