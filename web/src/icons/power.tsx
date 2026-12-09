import { createIcon } from "./create-icon";

/** Power */
export const PowerIcon = /* @__PURE__ */ createIcon(
  "power",
  "PowerIcon",
  () => (
    <>
      <circle
        cx="12"
        cy="13"
        r="7.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M16.47 6.85A7.6 7.6 0 1 1 7.53 6.85"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 3.4V11.4"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.5],
);
