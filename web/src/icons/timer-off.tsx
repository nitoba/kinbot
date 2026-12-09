import { createIcon } from "./create-icon";

/** Timer off */
export const TimerOffIcon = /* @__PURE__ */ createIcon(
  "timer-off",
  "TimerOffIcon",
  () => (
    <>
      <circle
        cx="12"
        cy="13.2"
        r="8.7"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M10.7 2.2H13.3A1.3 1.3 0 0 1 14.6 3.5V3.5A1.3 1.3 0 0 1 13.3 4.8H10.7A1.3 1.3 0 0 1 9.4 3.5V3.5A1.3 1.3 0 0 1 10.7 2.2z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 4.4V6.4"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 5.8A7.4 7.4 0 0 1 19.39 13.59"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M14.35 20.22A7.4 7.4 0 0 1 4.98 10.85"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M4 4L20 20"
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
