import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { ImageResponse } from "next/og";
import { EXERCISE_OG_PHOTO, EXERCISE_OG_SIZE, exerciseOgElement, type ExerciseOgContent } from "@/components/exercise-link/og";
import { ALL_PALETTES } from "@/lib/brand-palettes";

/**
 * DEC-PUB (decisión 6 de Martin, 13-nov: «≤ 300 kB siempre, meta ≤ 200») · peso REAL de la imagen para compartir de
 * `/e/<code>`, pintada por `next/og` (satori + resvg, sin mock) sin build.
 *
 *   [DEC-PUB7] el «mockup» (las cinco paletas) y la genérica ≤ 200 kB: el fondo es plano/degradé vertical a propósito.
 *   [DEC-PUB8] con una foto lisa la composición entra en la red de 280 kB; con textura de cámara NO entra (por eso la
 *              ruta sirve la miniatura JPEG tal cual): si un cambio de diseño abarata la foto, este test lo dice y se
 *              puede repensar el corte; si la encarece, el primero lo dice.
 *
 * Las fotos se arman acá como PNG (zlib, sin codificador JPEG en el server); el ruido es gaussiano por canal sobre un
 * degradé con una forma, como la foto sintética de EJ-E2E-2. Las mediciones con la tarjeta JPEG real de DEC-OGU (que
 * no se pueden hacer sin un codificador JPEG en node) están en `wip-20/dec-hallazgos.md` «## DEC-PUB».
 */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** PNG RGB 8 bits con un degradé, una «persona» (elipse) y ruido gaussiano σ por canal (semilla fija). */
function photoPng(w: number, h: number, sigma: number): Buffer {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const cx = x / w;
      const cy = y / h;
      const body = Math.hypot(cx - 0.5, (cy - 0.45) * 1.3) < 0.22 ? 1 : 0;
      const px = [180 + 50 * cx - 40 * cy - body * 90, 160 + 30 * Math.sin(cx * 6) - body * 70, 140 + 60 * cy - body * 40];
      for (let c = 0; c < 3; c++) raw[y * (w * 3 + 1) + 1 + x * 3 + c] = Math.max(0, Math.min(255, Math.round(px[c] + gauss() * sigma)));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const kB = (n: number) => n / 1024;
async function bytesOf(content: ExerciseOgContent): Promise<number> {
  return (await new ImageResponse(exerciseOgElement(content), EXERCISE_OG_SIZE).arrayBuffer()).byteLength;
}
const NAMES = { exerciseName: "Puente de glúteos con banda elástica", clinicName: "Consultorio de Kinesiología Norte" } as const;

describe("[DEC-PUB] peso real de la OG de /e/<code> (next/og sin mock)", () => {
  it("[DEC-PUB7] «mockup» (cinco paletas) y genérica ≤ 200 kB", { timeout: 60_000 }, async () => {
    const sizes: Record<string, number> = {};
    for (const p of ALL_PALETTES) sizes[p] = kB(await bytesOf({ ...NAMES, palette: p, imageDataUri: null }));
    sizes.generic = kB(await bytesOf(null));
    for (const [k, v] of Object.entries(sizes)) expect(v, `${k}: ${v.toFixed(1)} kB`).toBeLessThanOrEqual(200);
  });

  it("[DEC-PUB8] foto lisa → la composición entra en 280 kB; foto con textura de cámara → no entra (la ruta sirve la miniatura)", { timeout: 60_000 }, async () => {
    const uri = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
    const { width: w, height: h } = EXERCISE_OG_PHOTO;
    const smooth = kB(await bytesOf({ ...NAMES, palette: "coral", imageDataUri: uri(photoPng(w, h, 0)) }));
    expect(smooth, `lisa: ${smooth.toFixed(1)} kB`).toBeLessThanOrEqual(280);
    const textured = kB(await bytesOf({ ...NAMES, palette: "coral", imageDataUri: uri(photoPng(w, h, 14)) }));
    expect(textured, `con textura: ${textured.toFixed(1)} kB`).toBeGreaterThan(280);
  });
});
