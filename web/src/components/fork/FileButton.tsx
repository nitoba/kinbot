// fork: the app's way to ask for a file. The browser's own file field (a grey "Choose file" button and the file's name)
// never shows: a button of ours opens the system's picker through a real, hidden <input type="file"> that the button
// clicks. Unlike a <label> around a hidden input, the button is reachable with the keyboard, and Enter or Space
// opens the picker. The chosen files go to `onFiles`, and the input is emptied so the same file can be picked twice.
import { useRef, type ReactNode } from "react";

export function FileButton({
  onFiles,
  accept,
  multiple,
  disabled,
  className,
  children,
  "aria-label": ariaLabel,
  inputLabel,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  /** The button's classes. */
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
  /** The hidden input's name for tools that look for it; defaults to the button's `aria-label`. */
  inputLabel?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        aria-label={ariaLabel}
        disabled={disabled}
        className={className}
        onClick={() => input.current?.click()}
      >
        {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        tabIndex={-1}
        aria-label={inputLabel ?? ariaLabel}
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
