import { createIcon } from "./create-icon";

/** Done */
export const CheckIcon = /* @__PURE__ */ createIcon(
  "check",
  "CheckIcon",
  () => (
    <>
      <path
        d="M5.2 12.6l4.4 4.4 9.2-9.6"
        fill="none"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.4],
);
