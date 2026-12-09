import { createIcon } from "./create-icon";

/** Warning */
export const TriangleAlertIcon = /* @__PURE__ */ createIcon(
  "triangle-alert",
  "TriangleAlertIcon",
  () => (
    <>
      <path
        d="M13.49 5.4L20.11 17Q21.6 19.6 18.6 19.6L5.4 19.6Q2.4 19.6 3.89 17L10.51 5.4Q12 2.8 13.49 5.4z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M13.49 5.4L20.11 17Q21.6 19.6 18.6 19.6L5.4 19.6Q2.4 19.6 3.89 17L10.51 5.4Q12 2.8 13.49 5.4zM12 8.6H12A1.4 1.4 0 0 1 13.4 10V12.8A1.4 1.4 0 0 1 12 14.2H12A1.4 1.4 0 0 1 10.6 12.8V10A1.4 1.4 0 0 1 12 8.6zM10.5 17.1a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
