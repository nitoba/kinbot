import { createIcon } from "./create-icon";

/** Edit */
export const PencilIcon = /* @__PURE__ */ createIcon(
  "pencil",
  "PencilIcon",
  () => (
    <>
      <path
        d="M14.32 5.16L14.99 4.48Q16.13 3.35 17.26 4.48L19.52 6.74Q20.65 7.87 19.52 9.01L18.84 9.68Q17.71 10.82 16.58 9.68L14.32 7.42Q13.18 6.29 14.32 5.16z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M4.75 18.72L5.59 14.87Q5.87 13.6 6.79 12.68L11.28 8.2Q12.19 7.28 13.11 8.2L15.8 10.89Q16.72 11.81 15.8 12.72L11.32 17.21Q10.4 18.13 9.13 18.41L5.28 19.25Q4.6 19.4 4.75 18.72z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.4, 0.2],
);
