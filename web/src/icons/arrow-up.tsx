import { createIcon } from "./create-icon";

/** Up */
export const ArrowUpIcon = /* @__PURE__ */ createIcon(
  "arrow-up",
  "ArrowUpIcon",
  () => (
    <>
      <path
        d="M12 19.5v-15"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M6 10.5l6-6 6 6"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, 0.8],
);
