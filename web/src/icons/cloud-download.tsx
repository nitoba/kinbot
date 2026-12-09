import { createIcon } from "./create-icon";

/** Download from cloud */
export const CloudDownloadIcon = /* @__PURE__ */ createIcon(
  "cloud-download",
  "CloudDownloadIcon",
  () => (
    <>
      <path
        d="M6.8 20.18 C3.9 20.18 2 17.91 2 15.21 C2 12.84 3.5 11.11 5.6 10.57 C6.2 6.9 9 4.2 12.5 4.2 C15.6 4.2 18.1 6.36 18.8 9.49 C20.7 10.03 22 11.86 22 14.24 C22 17.48 19.8 20.18 17 20.18 Z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M6.8 20.18 C3.9 20.18 2 17.91 2 15.21 C2 12.84 3.5 11.11 5.6 10.57 C6.2 6.9 9 4.2 12.5 4.2 C15.6 4.2 18.1 6.36 18.8 9.49 C20.7 10.03 22 11.86 22 14.24 C22 17.48 19.8 20.18 17 20.18 Z M8.26 18.06C6.17 18.06 4.80 16.42 4.80 14.48C4.80 12.77 5.88 11.53 7.39 11.14C7.82 8.50 9.84 6.55 12.36 6.55C14.59 6.55 16.39 8.11 16.90 10.36C18.26 10.75 19.20 12.07 19.20 13.78C19.20 16.11 17.62 18.06 15.60 18.06Z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M12 9.8v5"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <path
        d="M9.4 12.4l2.6 2.6 2.6-2.6"
        fill="none"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ stroke: "var(--kbs-detail, currentColor)", strokeOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.7],
);
