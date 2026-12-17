import { withSupabase } from "npm:@supabase/server@^1";

const BUCKET = "marked-images";
const MAX_BYTES = 1_572_864; // 1.5 MB
const MAX_DIMENSION = 4096;
const MAX_FILES_PER_USER = 24;

interface VerifiedImage {
  ext: "webp" | "jpg" | "png";
  mime: "image/webp" | "image/jpeg" | "image/png";
}

function readU32BE(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readU32LE(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function readU16BE(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}

function ascii(b: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(b[start + i]);
  return out;
}

/**
 * Strict binary signature, dimension, and container-boundary check.
 * Rejects spoofed MIME types, SVG/HTML/EXE/PDF/ZIP files, oversized dimensions,
 * and polyglot files with trailing data appended after the image end marker.
 */
function verifyImageBytes(bytes: Uint8Array): VerifiedImage | null {
  if (bytes.length < 32 || bytes.length > MAX_BYTES) return null;

  // 1. WebP: "RIFF" + uint32LE size + "WEBP" + ("VP8 " | "VP8L" | "VP8X")
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const riffSize = readU32LE(bytes, 4);
    // Reject polyglot payloads appended past the RIFF container
    const expectedLen = riffSize + 8;
    if (expectedLen !== bytes.length && expectedLen + (riffSize % 2) !== bytes.length) {
      return null;
    }
    const chunk = ascii(bytes, 12, 4);
    if (chunk !== "VP8 " && chunk !== "VP8L" && chunk !== "VP8X") return null;
    return { ext: "webp", mime: "image/webp" };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR .. IEND with zero trailing bytes
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    if (ascii(bytes, 12, 4) !== "IHDR") return null;
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
      return null;
    }
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const len = readU32BE(bytes, offset);
      const type = ascii(bytes, offset + 4, 4);
      const next = offset + 12 + len;
      if (next > bytes.length) return null;
      if (type === "IEND") {
        return len === 0 && next === bytes.length ? { ext: "png", mime: "image/png" } : null;
      }
      offset = next;
    }
    return null;
  }

  // 3. JPEG: FF D8 FF ... SOFn dimensions ... FF D9 at exact EOF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
      return null;
    }
    let offset = 2;
    let foundSof = false;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS (entropy data follows)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return null;
      const segLen = readU16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.length) return null;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (segLen < 7) return null;
        const height = readU16BE(bytes, offset + 3);
        const width = readU16BE(bytes, offset + 5);
        if (width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
          return null;
        }
        foundSof = true;
      }
      offset += segLen;
    }
    return foundSof ? { ext: "jpg", mime: "image/jpeg" } : null;
  }

  return null;
}

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Kun POST er tillatt." }, { status: 405 });
    }

    // UserClaims exposes the JWT subject as `id` (there is no `sub` field).
    const userId = ctx.userClaims?.id;
    if (!userId) {
      return Response.json({ error: "Ikke innlogget." }, { status: 401 });
    }

    // Same rule as private.is_approved_member(): members must have confirmed two-factor.
    if ((ctx.jwtClaims as { aal?: string } | null)?.aal !== "aal2") {
      return Response.json({ error: "Bekreft innloggingen med tofaktor først." }, { status: 403 });
    }

    const { data: profile, error: profErr } = await ctx.supabaseAdmin
      .from("profiles")
      .select("status")
      .eq("id", userId)
      .maybeSingle();

    if (profErr) {
      console.error("profile lookup failed", profErr.code, profErr.message);
      return Response.json({ error: "Kunne ikke sjekke medlemsstatus." }, { status: 500 });
    }
    if (profile?.status !== "approved") {
      return Response.json({ error: "Kun godkjente medlemmer kan laste opp bilder." }, { status: 403 });
    }

    const { data: existingFiles, error: listErr } = await ctx.supabaseAdmin.storage
      .from(BUCKET)
      .list(userId, { limit: MAX_FILES_PER_USER + 1 });

    if (listErr) {
      return Response.json({ error: "Kunne ikke sjekke bildekvote." }, { status: 500 });
    }
    if ((existingFiles?.length ?? 0) >= MAX_FILES_PER_USER) {
      return Response.json(
        { error: `Maks ${MAX_FILES_PER_USER} lagrede bilder per medlem. Slett eldre annonser først.` },
        { status: 429 }
      );
    }

    let rawBuffer: ArrayBuffer;
    try {
      rawBuffer = await req.arrayBuffer();
    } catch {
      return Response.json({ error: "Kunne ikke lese bildeinnhold." }, { status: 400 });
    }

    if (rawBuffer.byteLength > MAX_BYTES) {
      return Response.json({ error: "Bildet er for stort (maks 1,5 MB)." }, { status: 413 });
    }

    const bytes = new Uint8Array(rawBuffer);
    const verified = verifyImageBytes(bytes);
    if (!verified) {
      return Response.json(
        { error: "Ugyldig bildefil. Kun ekte WebP, JPEG eller PNG uten ekstra vedlegg godtas." },
        { status: 415 }
      );
    }

    const path = `${userId}/${crypto.randomUUID()}.${verified.ext}`;
    const { error: upErr } = await ctx.supabaseAdmin.storage.from(BUCKET).upload(path, bytes, {
      contentType: verified.mime,
      upsert: false,
    });

    if (upErr) {
      return Response.json({ error: `Lagring feilet: ${upErr.message}` }, { status: 500 });
    }

    return Response.json({ path }, { status: 200 });
  }),
};
