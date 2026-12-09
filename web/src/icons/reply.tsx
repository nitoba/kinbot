import { createIcon } from "./create-icon";

/** Reply */
export const ReplyIcon = /* @__PURE__ */ createIcon(
  "reply",
  "ReplyIcon",
  () => (
    <>
      <rect
        x="8.5"
        y="9.8"
        width="11"
        height="10"
        rx="5"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M9.8 4.4L4.4 9.8L9.8 15.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M4.4 9.8H13.5a6 6 0 0 1 6 6V19.2"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.3],
);
