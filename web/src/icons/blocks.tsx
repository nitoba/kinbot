import { createIcon } from "./create-icon";

/** Blocks */
export const BlocksIcon = /* @__PURE__ */ createIcon(
  "blocks",
  "BlocksIcon",
  () => (
    <>
      <path
        d="M15.84 3.56Q17.4 2 18.96 3.56L20.44 5.04Q22 6.6 20.44 8.16L18.96 9.64Q17.4 11.2 15.84 9.64L14.36 8.16Q12.8 6.6 14.36 5.04z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="2.4"
        y="2.4"
        width="8.4"
        height="8.4"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="2.4"
        y="13.2"
        width="8.4"
        height="8.4"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="13.2"
        y="13.2"
        width="8.4"
        height="8.4"
        rx="3"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
