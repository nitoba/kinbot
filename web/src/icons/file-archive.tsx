import { createIcon } from "./create-icon";

/** Archive file */
export const FileArchiveIcon = /* @__PURE__ */ createIcon(
  "file-archive",
  "FileArchiveIcon",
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
      <rect
        x="6.8"
        y="9.6"
        width="10.4"
        height="3"
        rx="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="8"
        y="13.8"
        width="8"
        height="5.6"
        rx="1.8"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.2],
);
