import { createIcon } from "./create-icon";

/** What's new */
export const SparklesIcon = /* @__PURE__ */ createIcon(
  "sparkles",
  "SparklesIcon",
  () => (
    <>
      <circle
        cx="18.2"
        cy="5.8"
        r="3.3"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M10 4C10.9 9.6 12.7 11.4 18 12.3C12.7 13.2 10.9 15 10 21C9.1 15 7.3 13.2 2 12.3C7.3 11.4 9.1 9.6 10 4z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.2, 1.1],
);
