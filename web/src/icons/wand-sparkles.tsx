import { createIcon } from "./create-icon";

/** Magic */
export const WandSparklesIcon = /* @__PURE__ */ createIcon(
  "wand-sparkles",
  "WandSparklesIcon",
  () => (
    <>
      <circle
        cx="6.8"
        cy="6.8"
        r="3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.8 19.2L13 11"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M16.8 2.4C17.33 5.57 18.43 6.67 21.6 7.2C18.43 7.73 17.33 8.83 16.8 12C16.27 8.83 15.17 7.73 12 7.2C15.17 6.67 16.27 5.57 16.8 2.4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.3, 0.8],
);
