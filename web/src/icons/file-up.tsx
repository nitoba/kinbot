import { createIcon } from "./create-icon";

/** Upload file */
export const FileUpIcon = /* @__PURE__ */ createIcon("file-up", "FileUpIcon", () => (
  <>
    <path
      d="M8 2h6.2a1.6 1.6 0 0 1 1.1.5l4.2 4.2a1.6 1.6 0 0 1 .5 1.1V18a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4z"
      stroke="none"
      style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
    />
    <path
      d="M14.99 3.19L18.81 7.01Q19.8 8 18.4 8L16.4 8Q14 8 14 5.6L14 3.6Q14 2.2 14.99 3.19z"
      stroke="none"
      style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M12 13.2L12 19.6"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
    <path
      d="M8.6 16.2L12 12.8L15.4 16.2"
      fill="none"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
    />
  </>
));
