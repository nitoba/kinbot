// A photo too big for the model is made smaller instead of refused (issue #305, "Foto grande reduzida"). Phones take 10 to 20 MB
// pictures; a model reads a few MB at most (the strictest of the common ones takes 5 MB), and T3 stops at 10 MB. So a still
// picture over the limit is redrawn smaller (longest side down, then quality down) before it is uploaded, and a small note
// under the photo says so: "Shrunk the photo to fit the model (from 18 MB to 3 MB)". Every other file goes as it is.
//
// The note is Kinbot's own memory on this device, keyed by what the message will carry (name and size): the attachment that
// goes to T3 has no room for it, and nothing else about it changes. Another device shows the photo without the note.

/** The most a still photo may weigh when it goes to a model: the strictest common model limit. */
export const MODEL_PHOTO_LIMIT = 5 * 1024 * 1024;
/** A reduced photo aims below the limit, so a small mistake in the estimate never lands over it. */
const TARGET = Math.floor(MODEL_PHOTO_LIMIT * 0.8);
const REDUCIBLE = new Set(["image/jpeg", "image/png", "image/webp", "image/bmp"]);
const LONGEST_SIDE = 3072;
const STEPS: readonly { scale: number; quality: number }[] = [
  { scale: 1, quality: 0.86 },
  { scale: 1, quality: 0.74 },
  { scale: 0.75, quality: 0.8 },
  { scale: 0.75, quality: 0.68 },
  { scale: 0.5, quality: 0.7 },
  { scale: 0.35, quality: 0.65 },
];

/** Whether a picture is one to redraw: a still photo format, over the limit. (GIF, SVG and the rest go as they are.) */
export const needsReduction = (file: { type: string; size: number }): boolean =>
  REDUCIBLE.has(file.type) && file.size > MODEL_PHOTO_LIMIT;

/** Draws `file` at `scale` of its size (never beyond the longest side) as a JPEG; null when the browser can't read it. */
export type Render = (file: File, scale: number, quality: number) => Promise<Blob | null>;

/** The picture redrawn on a canvas, flat on white (a JPEG has no transparency). */
export const renderWithCanvas: Render = async (file, scale, quality) => {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!bitmap) return null;
  try {
    const fit = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height)) * scale;
    const width = Math.max(1, Math.round(bitmap.width * fit));
    const height = Math.max(1, Math.round(bitmap.height * fit));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  } finally {
    bitmap.close();
  }
};

const jpegName = (name: string) => `${name.replace(/\.[^./\\]+$/, "") || "photo"}.jpg`;

/**
 * The file to upload: the photo itself when it fits, else a smaller JPEG of it. `reducedFrom` is the original's size when it
 * was made smaller. A picture that can't be read or won't get small enough goes as it was: it is then refused as before.
 */
export async function reduceForModel(
  file: File,
  render: Render = renderWithCanvas,
): Promise<{ file: File; reducedFrom?: number }> {
  if (!needsReduction(file)) return { file };
  for (const { scale, quality } of STEPS) {
    let blob: Blob | null;
    try {
      blob = await render(file, scale, quality);
    } catch {
      return { file };
    }
    if (!blob) return { file };
    if (blob.size <= TARGET) {
      const reduced = new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
      rememberReduced(reduced.name, reduced.size, file.size);
      return { file: reduced, reducedFrom: file.size };
    }
  }
  return { file };
}

// ---- the note ----
const KEY = "kinbot.reducedPhotos";
const KEEP = 60;
const keyOf = (name: string, size: number) => `${size}:${name}`;
let remembered: Record<string, number> | null = null;

function load(): Record<string, number> {
  if (remembered) return remembered;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    remembered = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, number>) : {};
  } catch {
    remembered = {};
  }
  return remembered;
}

function rememberReduced(name: string, size: number, from: number) {
  const all = load();
  delete all[keyOf(name, size)];
  all[keyOf(name, size)] = from;
  for (const stale of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - KEEP))) delete all[stale];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* The note then lasts until the page closes. */
  }
}

/** The size the photo had before Kinbot made it smaller, or null when it was not (or this device doesn't know). */
export const reducedFrom = (name: string, size: number | null): number | null =>
  size === null ? null : (load()[keyOf(name, size)] ?? null);
