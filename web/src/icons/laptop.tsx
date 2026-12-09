import { createIcon } from "./create-icon";

/** Laptop */
export const LaptopIcon = /* @__PURE__ */ createIcon(
  "laptop",
  "LaptopIcon",
  () => (
    <>
      <rect
        x="4"
        y="3"
        width="16"
        height="13.6"
        rx="4.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="6.8"
        y="5.8"
        width="10.4"
        height="7.8"
        rx="2.2"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="2"
        y="18.2"
        width="20"
        height="3.8"
        rx="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.5],
);
