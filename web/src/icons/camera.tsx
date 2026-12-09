import { createIcon } from "./create-icon";

/** Camera */
export const CameraIcon = /* @__PURE__ */ createIcon(
  "camera",
  "CameraIcon",
  () => (
    <>
      <rect
        x="2"
        y="6.5"
        width="20"
        height="14.5"
        rx="5.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <rect
        x="8.2"
        y="3.4"
        width="7.6"
        height="5"
        rx="2.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M7 14a5 5 0 1 0 10 0a5 5 0 1 0 -10 0zM9.6 14a2.4 2.4 0 1 0 4.8 0a2.4 2.4 0 1 0 -4.8 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
