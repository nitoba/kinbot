import { createIcon } from "./create-icon";

/** Extensions */
export const PuzzleIcon = /* @__PURE__ */ createIcon(
  "puzzle",
  "PuzzleIcon",
  () => (
    <>
      <path
        d="M7.2 7.6H9.09A2.7 2.7 0 1 1 11.91 7.6H13A4.2 4.2 0 0 1 17.2 11.8V12.69A2.7 2.7 0 1 1 17.2 16.31V17.2A4.2 4.2 0 0 1 13 21.4H7.2A4.2 4.2 0 0 1 3 17.2V11.8A4.2 4.2 0 0 1 7.2 7.6z"
        stroke="none"
        style={{ fill: "var(--kbs-body, currentColor)", fillOpacity: "var(--kbs-body-opacity, 0.5)" }}
      />
      <path
        d="M7.2 7.6H9.09A2.7 2.7 0 1 1 11.91 7.6H13A4.2 4.2 0 0 1 17.2 11.8V12.69A2.7 2.7 0 1 1 17.2 16.31V17.2A4.2 4.2 0 0 1 13 21.4H7.2A4.2 4.2 0 0 1 3 17.2V11.8A4.2 4.2 0 0 1 7.2 7.6zM8.2 11H12A1.8 1.8 0 0 1 13.8 12.8V16.6A1.8 1.8 0 0 1 12 18.4H8.2A1.8 1.8 0 0 1 6.4 16.6V12.8A1.8 1.8 0 0 1 8.2 11z"
        stroke="none"
        fillRule="evenodd"
        clipRule="evenodd"
        style={{ fill: "var(--kbs-detail, currentColor)", fillOpacity: "var(--kbs-detail-opacity, 1)" }}
      />
    </>
  ),
  [-0.4, -0.8],
);
