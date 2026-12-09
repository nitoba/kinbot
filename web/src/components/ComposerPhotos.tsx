// The phone composer's camera and its two warnings (issue #73, boards `21 · Share`): the camera button
// beside "+", the notice when the camera is not allowed, and the one when the model can't see the picture.
import { useRef, useState } from "react";
import { CameraIcon, CameraOffIcon, CircleHelpIcon, EyeOffIcon, SendIcon, SparklesIcon } from "../icons";
import { takeAttachmentFiles } from "../lib/chatBehavior";
import { IconButton, Pill, Spinner } from "./ui";
import type { BotVision } from "../lib/vision";
import "./composer-photos.css";

/** `denied` only when the browser says so: the permission can't be read everywhere, and then the camera app asks itself. */
export async function cameraBlocked(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: "camera" as PermissionName });
    return status?.state === "denied";
  } catch {
    return false;
  }
}

/**
 * The camera button. A tap opens the phone's camera app (a file input with `capture`), so no camera access is asked
 * for on mount; when the browser already knows the camera is blocked, the tap says how to allow it instead.
 */
export function CameraButton({ onFiles, onBlocked }: { onFiles: (files: File[]) => void; onBlocked: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const owner = useRef(onFiles);
  owner.current = onFiles;
  const open = async () => {
    if (await cameraBlocked()) return onBlocked();
    input.current?.click();
  };
  return (
    <>
      <IconButton onClick={() => void open()} className="composer-camera size-9 bg-hover" aria-label="Take a photo">
        <CameraIcon size={18} />
      </IconButton>
      <input
        ref={input}
        aria-label="Camera"
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const files = takeAttachmentFiles(event.currentTarget);
          if (files.length) owner.current(files);
        }}
      />
    </>
  );
}

/** The camera is off for this app: where to turn it on, in a phone's own words. */
export function CameraBlockedNotice({ onDismiss }: { onDismiss: () => void }) {
  const [steps, setSteps] = useState(false);
  return (
    <div role="alert" className="composer-note is-muted">
      <CameraOffIcon size={16} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        Kinbot can't use the camera. Allow it in your phone's settings for this app.
        {steps && (
          <span className="mt-1 block text-[12px]">
            Open your phone's Settings, then Apps, Kinbot, Permissions, Camera, and choose Allow. Come back here and tap
            the camera again.
          </span>
        )}
      </span>
      <Pill
        variant="soft"
        className="composer-note-action"
        onClick={() => setSteps((value) => !value)}
        aria-expanded={steps}
      >
        <CircleHelpIcon size={14} aria-hidden="true" />
        How to allow
      </Pill>
      <button type="button" className="composer-note-close" onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

/**
 * A picture is waiting and the model can't look at it. It says so, offers a model that can, and keeps the send behind a
 * second tap (`asked`): nothing goes out silently.
 */
export function BlindModelNotice({
  botName,
  vision,
  asked,
  onSendAnyway,
}: {
  botName: string;
  vision: BotVision & { switchModel: () => Promise<void> };
  asked: boolean;
  onSendAnyway: () => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async () => {
    setSwitching(true);
    setFailed(false);
    try {
      await vision.switchModel();
    } catch {
      setFailed(true);
    } finally {
      setSwitching(false);
    }
  };
  return (
    <div role="status" className="composer-note is-warn" data-asked={asked || undefined}>
      <EyeOffIcon size={16} aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {botName}'s model{vision.modelName ? ` (${vision.modelName})` : ""} can't see images. It would only get the file
        names.{failed && " Couldn't switch the model. Try again."}
      </span>
      {vision.offer && (
        <Pill variant="soft" className="composer-note-action" onClick={() => void change()} disabled={switching}>
          {switching ? <Spinner /> : <SparklesIcon size={14} aria-hidden="true" />}Use {vision.offer.name} for this chat
        </Pill>
      )}
      {asked && (
        <Pill variant="soft" className="composer-note-action" onClick={onSendAnyway}>
          <SendIcon size={14} aria-hidden="true" />
          Send anyway
        </Pill>
      )}
    </div>
  );
}
