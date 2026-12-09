import { createIcon } from "./create-icon";

/** Cursor */
export const MousePointerIcon = /* @__PURE__ */ createIcon(
  "mouse-pointer",
  "MousePointerIcon",
  () => (
    <>
      <path
        d="M5.4 4.56L5.4 17.7Q5.4 19 6.35 18.12L8.08 16.52Q9.6 15.1 10.54 16.95L12.01 19.84Q12.6 21 13.79 20.48L14.41 20.22Q15.6 19.7 15 18.55L13.56 15.75Q12.6 13.9 14.68 13.83L17.1 13.74Q18.4 13.7 17.4 12.87L6.6 3.99Q5.4 3 5.4 4.56z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0.4, -0.3],
);
