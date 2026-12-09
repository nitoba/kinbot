import { createIcon } from "./create-icon";

/** Signal */
export const SignalIcon = /* @__PURE__ */ createIcon(
  "signal",
  "SignalIcon",
  () => (
    <>
      <rect
        x="2.3"
        y="16"
        width="3.2"
        height="5"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="7.7"
        y="11.5"
        width="3.2"
        height="9.5"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="13.1"
        y="7"
        width="3.2"
        height="14"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="18.5"
        y="3"
        width="3.2"
        height="18"
        rx="1.6"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
    </>
  ),
  [0, -0.8],
);
