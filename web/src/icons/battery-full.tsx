import { createIcon } from "./create-icon";

/** Battery full */
export const BatteryFullIcon = /* @__PURE__ */ createIcon("battery-full", "BatteryFullIcon", () => (
  <>
    <rect
      x="2"
      y="6.5"
      width="17.6"
      height="11"
      rx="4.2"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <rect
      x="5.2"
      y="9.4"
      width="11.2"
      height="5.2"
      rx="2"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <rect
      x="20.2"
      y="9.6"
      width="1.8"
      height="4.8"
      rx="0.9"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
