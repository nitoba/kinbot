import { createIcon } from "./create-icon";

/** Notifications */
export const BellIcon = /* @__PURE__ */ createIcon(
  "bell",
  "BellIcon",
  () => (
    <>
      <path
        d="M12 3.8C8.3 3.8 5.7 6.5 5.7 10L5.7 13.4C5.7 14.7 5.1 15.5 4.2 16.5C3.5 17.3 4 18.6 5.1 18.6L18.9 18.6C20 18.6 20.5 17.3 19.8 16.5C18.9 15.5 18.3 14.7 18.3 13.4L18.3 10C18.3 6.5 15.7 3.8 12 3.8Z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M12 3.8C8.3 3.8 5.7 6.5 5.7 10L5.7 13.4C5.7 14.7 5.1 15.5 4.2 16.5C3.5 17.3 4 18.6 5.1 18.6L18.9 18.6C20 18.6 20.5 17.3 19.8 16.5C18.9 15.5 18.3 14.7 18.3 13.4L18.3 10C18.3 6.5 15.7 3.8 12 3.8Z M12.00 6.72C9.56 6.72 7.84 8.51 7.84 10.82L7.84 13.06C7.84 13.92 7.45 14.45 6.85 15.11C6.39 15.63 6.72 16.49 7.45 16.49L16.55 16.49C17.28 16.49 17.61 15.63 17.15 15.11C16.55 14.45 16.16 13.92 16.16 13.06L16.16 10.82C16.16 8.51 14.44 6.72 12.00 6.72Z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="3"
        y="15.8"
        width="18"
        height="3.4"
        rx="1.7"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="9.2"
        y="19"
        width="5.6"
        height="3"
        rx="1.5"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
      <rect
        x="10.6"
        y="2"
        width="2.8"
        height="3.6"
        rx="1.4"
        stroke="none"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [0, -0.4],
);
