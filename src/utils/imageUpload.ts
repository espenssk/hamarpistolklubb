const MAX_DIMENSION = 1600;
const QUALITY = 0.82;
export const MAX_IMAGES_PER_POST = 4;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024; // 20 MB before client compression

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Kunne ikke lese bildefilen «${file.name}».`));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), mime, quality));
}

/**
 * Downscales a camera/desktop photo to <= 1600px and re-encodes it via <canvas>.
 * Re-encoding through <canvas> both shrinks 5-10 MB phone photos to ~150-250 KB
 * and strips all EXIF metadata (such as home GPS coordinates).
 */
export async function compressImageForUpload(file: File): Promise<{ blob: Blob; ext: string; mime: string }> {
  if (!file.type.startsWith("image/")) {
    throw new Error(`«${file.name}» er ikke en gyldig bildefil.`);
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error(`«${file.name}» er for stor (maks 20 MB før komprimering).`);
  }

  const img = await loadImage(file);
  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;

  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    if (width >= height) {
      height = Math.round((height * MAX_DIMENSION) / width);
      width = MAX_DIMENSION;
    } else {
      width = Math.round((width * MAX_DIMENSION) / height);
      height = MAX_DIMENSION;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Nettleseren støtter ikke bildebehandling.");

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  // Prefer WebP; fall back to JPEG if the browser doesn't encode WebP.
  const webp = await canvasToBlob(canvas, "image/webp", QUALITY);
  if (webp && webp.type === "image/webp") {
    return { blob: webp, ext: "webp", mime: "image/webp" };
  }

  const jpeg = await canvasToBlob(canvas, "image/jpeg", 0.85);
  if (!jpeg) throw new Error("Kunne ikke komprimere bildet.");
  return { blob: jpeg, ext: "jpg", mime: "image/jpeg" };
}
