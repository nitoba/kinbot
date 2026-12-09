import { createIcon } from "./create-icon";

/** Idea */
export const LightbulbIcon = /* @__PURE__ */ createIcon(
  "lightbulb",
  "LightbulbIcon",
  () => (
    <>
      <path
        d="M8.4 16.4C8.4 14.6 4.2 13.4 4.2 9.8a7.8 7.8 0 0 1 15.6 0c0 3.6-4.2 4.8-4.2 6.6z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M8.4 16.4C8.4 14.6 4.2 13.4 4.2 9.8a7.8 7.8 0 0 1 15.6 0c0 3.6-4.2 4.8-4.2 6.6zM10 14.6C10 13.4 6.6 12.2 6.6 9.8a5.4 5.4 0 0 1 10.8 0c0 2.4-3.4 3.6-3.4 4.8z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="8.6"
        y="16.2"
        width="6.8"
        height="5.8"
        rx="2.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.6],
);
