import { createIcon } from "./create-icon";

/** Upload */
export const UploadIcon = /* @__PURE__ */ createIcon(
  "upload",
  "UploadIcon",
  () => (
    <>
      <rect
        x="3.4"
        y="14.4"
        width="17.2"
        height="7"
        rx="3.5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.6 15.6V17.4a3 3 0 0 0 3 3h8.8a3 3 0 0 0 3-3V15.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 14.4V4.8"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M6.8 9.8L12 4.6L17.2 9.8"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -1.3],
);
