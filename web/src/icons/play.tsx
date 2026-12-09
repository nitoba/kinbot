import { createIcon } from "./create-icon";

/** Play */
export const PlayIcon = /* @__PURE__ */ createIcon("play", "PlayIcon", () => (
  <>
    <circle
      cx="12"
      cy="12"
      r="9.5"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M10.94 8.13L15.86 11.07Q17.4 12 15.86 12.93L10.94 15.87Q9.4 16.8 9.4 15L9.4 9Q9.4 7.2 10.94 8.13z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
