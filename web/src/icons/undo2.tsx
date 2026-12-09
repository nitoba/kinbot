import { createIcon } from "./create-icon";

/** Undo */
export const Undo2Icon = /* @__PURE__ */ createIcon(
  "undo2",
  "Undo2Icon",
  () => (
    <>
      <rect
        x="8"
        y="9.4"
        width="11.7"
        height="9.8"
        rx="4.9"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M8.4 4.8L3.8 9.4L8.4 14"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M3.8 9.4H14.8a4.9 4.9 0 0 1 0 9.8H7.5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.2, -0.6],
);
