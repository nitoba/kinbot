import { createIcon } from "./create-icon";

/** Favorite */
export const StarIcon = /* @__PURE__ */ createIcon(
  "star",
  "StarIcon",
  () => (
    <>
      <circle
        cx="12"
        cy="12.6"
        r="8.8"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12.73 4.43L14.49 8.12Q14.88 8.94 15.77 9.05L19.83 9.59Q21.51 9.81 20.28 10.98L17.31 13.79Q16.66 14.41 16.82 15.3L17.57 19.32Q17.88 20.99 16.38 20.18L12.79 18.23Q12 17.8 11.21 18.23L7.62 20.18Q6.12 20.99 6.43 19.32L7.18 15.3Q7.34 14.41 6.69 13.79L3.72 10.98Q2.49 9.81 4.17 9.59L8.23 9.05Q9.12 8.94 9.51 8.12L11.27 4.43Q12 2.9 12.73 4.43z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.6],
);
