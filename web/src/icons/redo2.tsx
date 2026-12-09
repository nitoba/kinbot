import { createIcon } from "./create-icon";

/** Redo */
export const Redo2Icon = /* @__PURE__ */ createIcon(
  "redo2",
  "Redo2Icon",
  () => (
    <>
      <rect
        x="4.3"
        y="9.4"
        width="11.7"
        height="9.8"
        rx="4.9"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M15.6 4.8L20.2 9.4L15.6 14"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M20.2 9.4H9.2a4.9 4.9 0 0 0 0 9.8H16.5"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.2, -0.6],
);
