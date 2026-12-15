const MAX_DIMENSION = 1600;
const MAX_SOURCE_DIMENSION = 12000;
const MAX_SOURCE_PIXELS = 50_000_000; // 50 MP decompression-bomb cap
const MAX_OUTPUT_BYTES = 1_572_864; // 1.5 MB server/bucket cap
const QUALITY = 0.82;
export const MAX_IMAGES_PER_POST = 4;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024; // 20 MB before client compression

const ALLOWED_INPUT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Inspects the first 12 bytes of a File to verify genuine JPEG, PNG, or WebP magic bytes
 * (blocks SVG, HTML, executables, and renamed non-image files before browser decoding).
 */
export async function hasValidImageSignature(file: File): Promise<boolean> {
  if (file.size < 32 || file.size > MAX_RAW_FILE_BYTES) return false;
  if (file.type && !ALLOWED_INPUT_TYPES.has(file.type.toLowerCase())) return false;

  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  // JPEG: FF D8 FF
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return true;
  }
  // WebP: "RIFF" .... "WEBP"
  if (
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    return true;
  }
  return false;
}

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
 * Verifies magic bytes, guards against pixel bombs, downscales to <= 1600px,
 * and re-encodes via <canvas> (stripping EXIF GPS & any embedded metadata/payloads).
 */
export async function compressImageForUpload(file: File): Promise<{ blob: Blob; ext: string; mime: string }> {
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error(`«${file.name}» er for stor (maks 20 MB før komprimering).`);
  }
  if (!(await hasValidImageSignature(file))) {
    throw new Error(`«${file.name}» avvist – kun ekte JPEG-, PNG- eller WebP-bilder er tillatt.`);
  }

  const img = await loadImage(file);
  const rawW = img.naturalWidth || img.width;
  const rawH = img.naturalHeight || img.height;

  if (
    rawW < 1 ||
    rawH < 1 ||
    rawW > MAX_SOURCE_DIMENSION ||
    rawH > MAX_SOURCE_DIMENSION ||
    rawW * rawH > MAX_SOURCE_PIXELS
  ) {
    throw new Error(`Bildet «${file.name}» har ugyldig oppløsning.`);
  }

  let width = rawW;
  let height = rawH;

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

  for (const q of [QUALITY, 0.72, 0.6]) {
    const webp = await canvasToBlob(canvas, "image/webp", q);
    if (webp && webp.type === "image/webp" && webp.size <= MAX_OUTPUT_BYTES) {
      return { blob: webp, ext: "webp", mime: "image/webp" };
    }
  }

  for (const q of [0.82, 0.7, 0.58]) {
    const jpeg = await canvasToBlob(canvas, "image/jpeg", q);
    if (jpeg && jpeg.size <= MAX_OUTPUT_BYTES) {
      return { blob: jpeg, ext: "jpg", mime: "image/jpeg" };
    }
  }

  throw new Error(`Kunne ikke komprimere «${file.name}» under 1,5 MB.`);
}
