import { createIcon } from "./create-icon";

/** Image file */
export const FileImageIcon = /* @__PURE__ */ createIcon(
  "file-image",
  "FileImageIcon",
  () => (
    <>
      <path
        d="M4 6Q4 2 8 2L12.6 2Q14 2 14.99 2.99L19.01 7.01Q20 8 20 9.4L20 18Q20 22 16 22L8 22Q4 22 4 18z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M14.99 2.99Q14 2 14 3.4L14 6.6Q14 8 15.4 8L18.6 8Q20 8 19.01 7.01z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <circle
        cx="8.6"
        cy="10.6"
        r="1.9"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M7.3 19.6Q6 19.6 6.8 18.58L9.6 15.02Q10.4 14 11.23 15L12.37 16.4Q13.2 17.4 14.12 16.48L14.28 16.32Q15.2 15.4 15.92 16.48L17.28 18.52Q18 19.6 16.7 19.6z"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.2],
);
