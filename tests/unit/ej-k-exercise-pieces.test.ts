import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CROP_ACCEPT,
  CROP_COPY,
  CROP_MAX_ZOOM,
  INITIAL_CROP,
  baseCropSize,
  canCrop,
  checkCropInput,
  clampCropState,
  cropRect,
  integerSourceRect,
  maxZoomFor,
  outputSizeFor,
  panBy,
  prepareExerciseImage,
  previewTransform,
  zoomTo,
  type ExerciseCropDeps,
} from "@/lib/exercise-image-crop";
import type { CanvasLike } from "@/lib/photo-resize";
import {
  EXERCISE_CODE_ALPHABET,
  EXERCISE_CODE_RE,
  codeFromBytes,
  exerciseLinkPath,
  exerciseLinkUrl,
  exerciseWhatsAppText,
  exerciseWhatsAppUrl,
  formatRest,
  formatWeight,
  gramsToKgInput,
  isValidExerciseCode,
  parseKg,
  weightRestLine,
  WEIGHT_COPY,
} from "@/lib/exercise-link-logic";
import { generateExerciseLinkCode } from "@/lib/exercise-link-code";
import {
  EXERCISE_IMAGE_DTO_KEYS,
  EXERCISE_IMAGE_LIMITS,
  ReorderExerciseImagesInput,
  UpdateExerciseImageCaptionInput,
  exerciseImageStorageKey,
  firstFreeImagePosition,
  galleryAlt,
  gallerySlideLabel,
  isExerciseImageAspectOk,
  isSameImageSet,
  toExerciseImageDTO,
} from "@/lib/exercise-images-types";
import {
  EXERCISE_PUBLIC_GALLERY_KEYS,
  EXERCISE_PUBLIC_VIEW_KEYS,
  EXERCISE_SHARE_PRESCRIPTION_KEYS,
  ExerciseSharePrescription,
  PORTAL_SHARED_EXERCISE_DTO_KEYS,
  STAFF_EXERCISE_SHARE_DTO_KEYS,
  toExercisePublicView,
  toPortalSharedExerciseDTO,
  toStaffExerciseShareDTO,
  type ExerciseShareRowLike,
} from "@/lib/exercise-share-types";

/**
 * [EJ-K] F1 W1 (bc-design-f1 §F): piezas puras de imágenes 4:5, link público y peso/descanso. Símbolos REALES; lo
 * único falso es el navegador (decode y canvas por `deps`) y la fuente de bytes del código.
 */

const M31 = readFileSync(
  resolve(process.cwd(), "prisma/migrations/20261113120000_bc_ejercicios/migration.sql"),
  "utf8"
);

// ─── [EJ-K1] matemática del recorte ───────────────────────────────────────────────────────────────────────────────

describe("[EJ-K1] recorte 4:5: base, zoom, arrastre y salida", () => {
  const land = { width: 4000, height: 3000 }; // apaisada: manda el alto
  const tall = { width: 1080, height: 1920 }; // más alta que 4:5: manda el ancho

  it("[EJ-K1] el 4:5 más grande que entra, centrado (zoom 1)", () => {
    expect(baseCropSize(land)).toEqual({ width: 2400, height: 3000 });
    expect(baseCropSize(tall)).toEqual({ width: 1080, height: 1350 });
    expect(cropRect(land, INITIAL_CROP)).toEqual({ x: 800, y: 0, width: 2400, height: 3000 });
    expect(cropRect(tall, INITIAL_CROP)).toEqual({ x: 0, y: 285, width: 1080, height: 1350 });
  });

  it("[EJ-K1] el estado se acota: el recorte nunca sale de la imagen ni pasa el zoom máximo", () => {
    const s = clampCropState(land, { zoom: 99, cx: -3, cy: 7 });
    expect(s.zoom).toBe(CROP_MAX_ZOOM);
    const r = cropRect(land, s);
    expect(r.x).toBeCloseTo(0);
    expect(r.y + r.height).toBeCloseTo(3000);
    expect(r.width / r.height).toBeCloseTo(0.8);
    // NaN (un slider vacío) no rompe: cae al mínimo.
    expect(clampCropState(land, { zoom: Number.NaN, cx: 0.5, cy: 0.5 }).zoom).toBe(1);
  });

  it("[EJ-K1] el zoom máximo no deja el recorte bajo 480 px de ancho", () => {
    expect(maxZoomFor({ width: 1080, height: 1350 })).toBeCloseTo(2.25);
    expect(maxZoomFor({ width: 480, height: 600 })).toBe(1);
    expect(maxZoomFor(land)).toBe(CROP_MAX_ZOOM);
    expect(cropRect({ width: 1080, height: 1350 }, { zoom: 3, cx: 0.5, cy: 0.5 }).width).toBeCloseTo(480);
  });

  it("[EJ-K1] arrastrar a la derecha mueve la imagen a la derecha (el recorte a la izquierda), escalado al marco", () => {
    // Marco de 300 px sobre un recorte de 2400 px: 1 px de pantalla = 8 px de imagen.
    const s = panBy(land, INITIAL_CROP, 50, 0, 300);
    expect(cropRect(land, s).x).toBeCloseTo(800 - 400);
    // Hasta el borde y no más.
    const far = panBy(land, INITIAL_CROP, 10_000, 0, 300);
    expect(cropRect(land, far).x).toBeCloseTo(0);
    // En zoom 1 de una apaisada no hay recorrido vertical.
    expect(cropRect(land, panBy(land, INITIAL_CROP, 0, 80, 300)).y).toBeCloseTo(0);
  });

  it("[EJ-K1] el zoom con ancla deja fijo el punto de la imagen bajo el ancla", () => {
    const before = cropRect(land, INITIAL_CROP);
    const anchor = { fx: 0.25, fy: 0.75 };
    const pt = { x: before.x + anchor.fx * before.width, y: before.y + anchor.fy * before.height };
    const after = cropRect(land, zoomTo(land, INITIAL_CROP, 2, anchor));
    expect(after.width).toBeCloseTo(1200);
    expect(after.x + anchor.fx * after.width).toBeCloseTo(pt.x);
    expect(after.y + anchor.fy * after.height).toBeCloseTo(pt.y);
    // Sin ancla: el centro.
    const c = cropRect(land, zoomTo(land, INITIAL_CROP, 2));
    expect(c.x + c.width / 2).toBeCloseTo(2000);
  });

  it("[EJ-K1] el preview sale del mismo rectángulo que el canvas", () => {
    const t = previewTransform(land, INITIAL_CROP, 300);
    expect(t.scale).toBeCloseTo(300 / 2400);
    expect(t.x).toBeCloseTo(-800 * (300 / 2400));
    expect(t.y).toBeCloseTo(0);
  });

  it("[EJ-K1] salida 1080×1350, sin agrandar, múltiplo de 4 y mínimo 480×600", () => {
    expect(outputSizeFor({ x: 0, y: 0, width: 2400, height: 3000 })).toEqual({ width: 1080, height: 1350 });
    expect(outputSizeFor({ x: 0, y: 0, width: 803.7, height: 1004.6 })).toEqual({ width: 800, height: 1000 });
    expect(outputSizeFor({ x: 0, y: 0, width: 481.9, height: 602.4 })).toEqual({ width: 480, height: 600 });
    expect(outputSizeFor({ x: 0, y: 0, width: 479, height: 598.75 })).toBeNull();
    for (const w of [480, 517, 803, 1079, 1080, 3000]) {
      const o = outputSizeFor({ x: 0, y: 0, width: w, height: (w * 5) / 4 })!;
      expect(isExerciseImageAspectOk(o.width, o.height)).toBe(true); // el server nunca rechaza lo que sale de acá
    }
    expect(canCrop({ width: 480, height: 600 })).toBe(true);
    expect(canCrop({ width: 600, height: 590 })).toBe(false); // 4:5 de 472 de ancho
  });

  it("[EJ-K1] el rectángulo de origen en enteros queda adentro de la imagen", () => {
    const r = integerSourceRect({ width: 1001, height: 999 }, { x: 200.6, y: -0.4, width: 799.2, height: 999.4 });
    expect(r.x).toBe(201);
    expect(r.y).toBe(0);
    expect(r.x + r.width).toBeLessThanOrEqual(1001);
    expect(r.y + r.height).toBeLessThanOrEqual(999);
  });

  it("[EJ-K1] entrada PNG/JPEG/WEBP ≤ 20 MB, sin HEIC", () => {
    expect(checkCropInput({ type: "image/webp", size: 5 })).toEqual({ ok: true, type: "image/webp" });
    expect(checkCropInput({ type: "", size: 5, name: "paso.JPEG" })).toEqual({ ok: true, type: "image/jpeg" });
    expect(checkCropInput({ type: "image/heic", size: 5 })).toEqual({ ok: false, error: CROP_COPY.badType });
    expect(checkCropInput({ type: "image/png", size: 0 })).toEqual({ ok: false, error: CROP_COPY.empty });
    expect(checkCropInput({ type: "image/png", size: 20 * 1_048_576 + 1 })).toEqual({ ok: false, error: CROP_COPY.inputTooBig });
    expect(CROP_ACCEPT).not.toMatch(/heic/i);
  });
});

// ─── [EJ-K2] codificación ─────────────────────────────────────────────────────────────────────────────────────────

/** Canvas falso: registra lo que se dibuja y devuelve blobs del tamaño de `sizes` por intento. */
function fakeDeps(opts: { width: number; height: number; sizes?: number[]; decodeFails?: boolean }) {
  const ops: string[] = [];
  let released = 0;
  let attempt = 0;
  let made = 0;
  const sideCanvas = (): CanvasLike => ({
    width: 0,
    height: 0,
    getContext: () => ({
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
      globalCompositeOperation: "source-over",
      fillStyle: "",
      drawImage: () => {},
      getImageData: () => ({ data: [] }),
      fillRect: () => {},
    }),
    toBlob: (cb, type) => cb(new Blob([new Uint8Array(10)], { type: type ?? "image/png" })),
  });
  const canvas: CanvasLike = {
    width: 0,
    height: 0,
    getContext: () => ({
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
      globalCompositeOperation: "source-over",
      fillStyle: "",
      drawImage: (_i: unknown, ...a: number[]) => void ops.push(`draw ${a.join(",")}`),
      getImageData: () => ({ data: [] }),
      fillRect: (...a: number[]) => void ops.push(`fill ${a.join(",")}`),
    }),
    toBlob: (cb, type, quality) => {
      ops.push(`blob ${type} ${quality}`);
      const size = opts.sizes?.[attempt++] ?? 300_000;
      cb(new Blob([new Uint8Array(size)], { type: type ?? "image/png" }));
    },
  };
  const deps: ExerciseCropDeps = {
    decode: async () => {
      if (opts.decodeFails) throw new Error("decode");
      return { image: {} as CanvasImageSource, width: opts.width, height: opts.height, release: () => void released++ };
    },
    // DEC-OGU: la tarjeta OG usa dos canvas más DESPUÉS de la foto; van aparte (otros ops, blobs chicos) para que
    // estos tests sigan mirando solo la foto.
    createCanvas: () => (made++ === 0 ? canvas : sideCanvas()),
  };
  return { deps, ops, canvas, released: () => released };
}

const pngFile = (size = 1000) => new File([new Uint8Array(size)], "paso.png", { type: "image/png" });

describe("[EJ-K2] codificación: JPEG 4:5 sobre blanco, calidades en orden", () => {
  it("[EJ-K2] dibuja el recorte del estado a 1080×1350, blanco debajo, JPEG 0,85", async () => {
    const f = fakeDeps({ width: 4000, height: 3000 });
    const r = await prepareExerciseImage(pngFile(), { zoom: 1, cx: 0.5, cy: 0.5 }, f.deps);
    expect(r).toMatchObject({ ok: true, width: 1080, height: 1350, quality: 0.85 });
    if (!r.ok) throw new Error("no");
    expect(r.file.type).toBe("image/jpeg");
    expect(r.file.name).toBe("imagen.jpg");
    expect(f.canvas.width).toBe(1080);
    expect(f.canvas.height).toBe(1350);
    expect(f.ops[0]).toBe("fill 0,0,1080,1350"); // el blanco ANTES de la imagen
    expect(f.ops[1]).toBe("draw 800,0,2400,3000,0,0,1080,1350");
    expect(f.ops[2]).toBe("blob image/jpeg 0.85");
    expect(f.released()).toBe(1);
  });

  it("[EJ-K2] si pesa más de 1,5 MB baja la calidad; si nunca entra, el error", async () => {
    const big = EXERCISE_IMAGE_LIMITS.maxBytes + 1;
    const f = fakeDeps({ width: 1080, height: 1350, sizes: [big, big, 900_000] });
    const r = await prepareExerciseImage(pngFile(), undefined, f.deps);
    expect(r).toMatchObject({ ok: true, quality: 0.7 });
    const g = fakeDeps({ width: 1080, height: 1350, sizes: [big, big, big, big] });
    expect(await prepareExerciseImage(pngFile(), undefined, g.deps)).toEqual({ ok: false, error: CROP_COPY.tooBig });
  });

  it("[EJ-K2] chica, ilegible o de otro tipo: error claro y nunca tira", async () => {
    expect(await prepareExerciseImage(pngFile(), undefined, fakeDeps({ width: 400, height: 500 }).deps)).toEqual({
      ok: false,
      error: CROP_COPY.tooSmall,
    });
    const bad = fakeDeps({ width: 1, height: 1, decodeFails: true });
    expect(await prepareExerciseImage(pngFile(), undefined, bad.deps)).toEqual({ ok: false, error: CROP_COPY.unreadable });
    const gif = new File([new Uint8Array(4)], "a.gif", { type: "image/gif" });
    expect(await prepareExerciseImage(gif, undefined, fakeDeps({ width: 2000, height: 2000 }).deps)).toEqual({
      ok: false,
      error: CROP_COPY.badType,
    });
  });

  it("[EJ-K2] sin agrandar: un recorte de 800 sale de 800×1000", async () => {
    const f = fakeDeps({ width: 800, height: 1200 });
    expect(await prepareExerciseImage(pngFile(), undefined, f.deps)).toMatchObject({ ok: true, width: 800, height: 1000 });
  });
});

// ─── [EJ-K3] código del link ──────────────────────────────────────────────────────────────────────────────────────

describe("[EJ-K3] código base58 de 12 con rejection sampling", () => {
  it("[EJ-K3] el alfabeto es base58 y coincide con el CHECK de M31", () => {
    expect(EXERCISE_CODE_ALPHABET).toHaveLength(58);
    expect(new Set(EXERCISE_CODE_ALPHABET).size).toBe(58);
    expect(EXERCISE_CODE_ALPHABET).not.toMatch(/[0OIl]/);
    expect(M31).toContain(`"publicCode" ~ '^[1-9A-HJ-NP-Za-km-z]{12}$'`);
    expect(EXERCISE_CODE_RE.source).toBe("^[1-9A-HJ-NP-Za-km-z]{12}$");
    for (const ch of EXERCISE_CODE_ALPHABET) expect(/^[1-9A-HJ-NP-Za-km-z]$/.test(ch)).toBe(true);
  });

  it("[EJ-K3] los bytes ≥ 232 se descartan (sin sesgo de módulo)", () => {
    // 232..255 descartados; 0 → «1», 57 → «z», 58 → «1» otra vez, 231 → 231 % 58 = 57 → «z».
    const batches = [Uint8Array.from([232, 255, 0, 57, 58, 231, 240, 1, 2, 3, 4, 5, 6, 7, 8, 9])];
    const code = codeFromBytes(() => batches.shift() ?? new Uint8Array(16));
    expect(code).toBe("1z1z23456789");
    expect(isValidExerciseCode(code)).toBe(true);
  });

  it("[EJ-K3] una fuente rota no cuelga el request", () => {
    expect(() => codeFromBytes(() => new Uint8Array(16).fill(250))).toThrow();
  });

  it("[EJ-K3] el generador real (randomBytes) da códigos válidos y distintos", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const c = generateExerciseLinkCode();
      expect(isValidExerciseCode(c)).toBe(true);
      seen.add(c);
    }
    expect(seen.size).toBe(500);
  });

  it("[EJ-K3] validación, ruta y URL", () => {
    expect(isValidExerciseCode("abcDEF123456")).toBe(true);
    expect(isValidExerciseCode("abcDEF12345")).toBe(false);
    expect(isValidExerciseCode("abcDEF12345O")).toBe(false);
    expect(isValidExerciseCode("abcDEF12345/")).toBe(false);
    expect(isValidExerciseCode(null)).toBe(false);
    expect(exerciseLinkPath("abcDEF123456")).toBe("/e/abcDEF123456");
    expect(exerciseLinkUrl("https://app.example.com/", "abcDEF123456")).toBe("https://app.example.com/e/abcDEF123456");
    expect(exerciseLinkUrl("https://app.example.com", "../pagar")).toBeNull();
  });
});

// ─── [EJ-K4] peso y descanso ──────────────────────────────────────────────────────────────────────────────────────

describe("[EJ-K4] formatWeight / formatRest / parseKg", () => {
  it("[EJ-K4] peso en kg con coma, sin ceros de más", () => {
    expect(formatWeight(2500)).toBe("2,5 kg");
    expect(formatWeight(1000)).toBe("1 kg");
    expect(formatWeight(500)).toBe("0,5 kg");
    expect(formatWeight(2250)).toBe("2,25 kg");
    expect(formatWeight(300_000)).toBe("300 kg");
    expect(formatWeight(null)).toBe("");
    expect(gramsToKgInput(12_500)).toBe("12,5");
  });

  it("[EJ-K4] descanso: «60 s», «1 min 30 s», «2 min»", () => {
    expect(formatRest(45)).toBe("45 s");
    expect(formatRest(60)).toBe("60 s");
    expect(formatRest(90)).toBe("1 min 30 s");
    expect(formatRest(120)).toBe("2 min");
    expect(formatRest(900)).toBe("15 min");
    expect(formatRest(null)).toBe("");
    expect(weightRestLine({ weightGrams: 2500, restSeconds: 60 })).toBe("2,5 kg · Descanso 60 s");
    expect(weightRestLine({ weightGrams: null, restSeconds: 90 })).toBe("Descanso 1 min 30 s");
    expect(weightRestLine({ weightGrams: null, restSeconds: null })).toBe("");
  });

  it("[EJ-K4] parseKg: coma o punto, paso 0,5, rango 0,5..300, vacío = sin peso", () => {
    expect(parseKg("2,5")).toEqual({ ok: true, grams: 2500 });
    expect(parseKg("2.5")).toEqual({ ok: true, grams: 2500 });
    expect(parseKg(" 10 kg ")).toEqual({ ok: true, grams: 10_000 });
    expect(parseKg("0,5")).toEqual({ ok: true, grams: 500 });
    expect(parseKg("300")).toEqual({ ok: true, grams: 300_000 });
    expect(parseKg("")).toEqual({ ok: true, grams: null });
    expect(parseKg("2,25")).toEqual({ ok: false, error: WEIGHT_COPY.step });
    expect(parseKg("0")).toEqual({ ok: false, error: WEIGHT_COPY.range });
    expect(parseKg("300,5")).toEqual({ ok: false, error: WEIGHT_COPY.range });
    expect(parseKg("-2")).toEqual({ ok: false, error: WEIGHT_COPY.invalid });
    // «1.000» se lee como 1 kg (punto decimal): como miles serían 1000 kg, fuera de rango igual.
    expect(parseKg("1.000")).toEqual({ ok: true, grams: 1000 });
    expect(parseKg("dos")).toEqual({ ok: false, error: WEIGHT_COPY.invalid });
  });

  it("[EJ-K4] zod de la prescripción = CHECK de M31 (gramos 1..300000, segundos 1..900)", () => {
    expect(M31).toContain(`("weightGrams" IS NULL OR "weightGrams" BETWEEN 1 AND 300000)`);
    expect(M31).toContain(`("restSeconds" IS NULL OR "restSeconds" BETWEEN 1 AND 900)`);
    expect(ExerciseSharePrescription.parse({ weightGrams: "2500", restSeconds: 60 })).toMatchObject({ weightGrams: 2500, restSeconds: 60 });
    expect(ExerciseSharePrescription.parse({ weightGrams: "", restSeconds: null })).toMatchObject({ weightGrams: null, restSeconds: null });
    for (const bad of [{ weightGrams: 0 }, { weightGrams: 300_001 }, { weightGrams: 2.5 }, { restSeconds: 901 }, { restSeconds: 0 }]) {
      expect(ExerciseSharePrescription.safeParse(bad).success).toBe(false);
    }
    expect(ExerciseSharePrescription.safeParse({ weightGrams: 1, restSeconds: 900 }).success).toBe(true);
  });
});

// ─── [EJ-K5] texto de WhatsApp ────────────────────────────────────────────────────────────────────────────────────

describe("[EJ-K5] WhatsApp: texto de C-EJ9, sin datos clínicos", () => {
  const url = "https://app.example.com/e/abcDEF123456";
  it("[EJ-K5] el texto literal, con y sin nombre", () => {
    expect(exerciseWhatsAppText({ firstName: "Ana", exerciseName: "Puente de glúteos", clinicName: "Consultorio Sur", url })).toBe(
      `Hola Ana, te comparto el ejercicio «Puente de glúteos» de Consultorio Sur: ${url}`
    );
    expect(exerciseWhatsAppText({ firstName: "  ", exerciseName: "Plancha\n lateral", clinicName: " TMP ", url })).toBe(
      `Hola, te comparto el ejercicio «Plancha lateral» de TMP: ${url}`
    );
  });

  it("[EJ-K5] la firma no admite la indicación ni la prescripción: el texto no las trae aunque viajen en el objeto", () => {
    const input = {
      firstName: "Ana",
      exerciseName: "Puente",
      clinicName: "Sur",
      url,
      instructions: "Post operatorio de LCA, no cargar peso",
      weightGrams: 2500,
    } as Parameters<typeof exerciseWhatsAppText>[0];
    const text = exerciseWhatsAppText(input);
    expect(text).not.toMatch(/LCA|operatorio|2,5|kg|serie|descanso/i);
  });

  it("[EJ-K5] wa.me al celular; sin celular válido, wa.me/?text=", () => {
    const base = { firstName: "Ana", exerciseName: "Puente", clinicName: "Sur", url };
    expect(exerciseWhatsAppUrl({ ...base, e164: "+5491122334455" })).toMatch(/^https:\/\/wa\.me\/5491122334455\?text=Hola%20Ana/);
    expect(exerciseWhatsAppUrl({ ...base, e164: null })).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(decodeURIComponent(exerciseWhatsAppUrl({ ...base, e164: null }).split("?text=")[1])).toContain(url);
  });
});

// ─── [EJ-K6] claves de los DTO ────────────────────────────────────────────────────────────────────────────────────

describe("[EJ-K6] allow-list de los DTO (público, portal, staff, imagen)", () => {
  const row: ExerciseShareRowLike & Record<string, unknown> = {
    id: "share_1",
    exerciseId: "ex_secreto",
    tenantId: "t_secreto",
    patientId: "p_secreto",
    sharedByUserId: "u_secreto",
    sets: null,
    reps: 15,
    durationSeconds: null,
    weightGrams: 2500,
    restSeconds: 90,
    frequency: "3 veces por semana",
    instructions: "Lento.",
    sharedAt: new Date("2026-11-14T01:30:00.000Z"), // 13-nov 22:30 en AR
    revokedAt: null,
    updatedAt: new Date("2026-11-14T01:30:00.000Z"),
    publicCode: "abcDEF123456",
    publicCodeIssuedAt: new Date("2026-11-14T01:31:00.000Z"),
    exercise: { name: "Puente", archivedAt: null, defaultSets: 3, defaultReps: 12, durationSeconds: null, instructions: "Apoyá los pies." },
  };

  it("[EJ-K6] público: exactamente las claves de C-EJ7, sin ids, paciente ni claves de Storage", () => {
    const wide = {
      ...row,
      patient: { firstName: "Ana", lastName: "Secreto" },
      tenant: { name: "Consultorio Sur", id: "t_secreto", slug: "sur" },
      exercise: { ...row.exercise, id: "ex_secreto", tenantId: "t_secreto" },
    };
    const view = toExercisePublicView(wide, {
      gallery: [{ url: "https://s/sig?1", width: 1080, height: 1350, caption: "Paso 1", id: "img_secreto", storageKey: "tenants/t_secreto/x" } as never],
      youtubeEmbed: null,
    });
    expect(Object.keys(view).sort()).toEqual([...EXERCISE_PUBLIC_VIEW_KEYS].sort());
    // DEC-PUB (decisión 6, enmienda de C-EJ7): `palette` = la key validada de `Tenant.palette` (no es dato personal).
    expect(EXERCISE_PUBLIC_VIEW_KEYS).toEqual([
      "clinicName",
      "palette",
      "exerciseName",
      "gallery",
      "youtubeEmbed",
      "exerciseInstructions",
      "prescription",
      "sharedOn",
    ]);
    expect(Object.keys(view.gallery[0]).sort()).toEqual([...EXERCISE_PUBLIC_GALLERY_KEYS].sort());
    expect(Object.keys(view.prescription).sort()).toEqual([...EXERCISE_SHARE_PRESCRIPTION_KEYS].sort());
    expect(JSON.stringify(view)).not.toMatch(/secreto|share_1|abcDEF|tenants\//i);
    expect(view).toMatchObject({
      clinicName: "Consultorio Sur",
      palette: "sky", // `wide.tenant` no trae `palette` → la de siempre
      exerciseName: "Puente",
      exerciseInstructions: "Apoyá los pies.",
      sharedOn: "2026-11-13",
      prescription: { sets: 3, reps: 15, weightGrams: 2500, restSeconds: 90, instructions: "Lento." },
    });
  });

  it("[EJ-K6] portal: peso, descanso y galería sin ids; staff: prescripción con peso/descanso y link", () => {
    const portal = toPortalSharedExerciseDTO(row, null, [
      { url: "https://s/1", width: 1080, height: 1350, caption: null, id: "img_secreto" } as never,
    ])!;
    expect(Object.keys(portal).sort()).toEqual([...PORTAL_SHARED_EXERCISE_DTO_KEYS].sort());
    expect(portal).toMatchObject({ weightGrams: 2500, restSeconds: 90 });
    expect(Object.keys(portal.gallery[0]).sort()).toEqual(["caption", "height", "url", "width"]);
    expect(JSON.stringify(portal)).not.toMatch(/secreto|abcDEF/);
    expect(toPortalSharedExerciseDTO(row, null)!.gallery).toEqual([]);

    const staff = toStaffExerciseShareDTO(row, "Lic. Gómez");
    expect(Object.keys(staff).sort()).toEqual([...STAFF_EXERCISE_SHARE_DTO_KEYS].sort());
    expect(Object.keys(staff.prescription).sort()).toEqual([...EXERCISE_SHARE_PRESCRIPTION_KEYS].sort());
    expect(staff.publicLink).toEqual({ code: "abcDEF123456", issuedAt: "2026-11-14T01:31:00.000Z" });
    // Revocado con código guardado (EJ-MIG-H1): el DTO no lo muestra.
    expect(toStaffExerciseShareDTO({ ...row, revokedAt: new Date() }, null).publicLink).toBeNull();
    expect(toStaffExerciseShareDTO({ ...row, publicCode: null, publicCodeIssuedAt: null }, null).publicLink).toBeNull();
  });

  it("[EJ-K6] imagen: DTO sin storageKey, alt y etiqueta de la galería", () => {
    const dto = toExerciseImageDTO(
      { id: "img1", position: 2, width: 1080, height: 1350, caption: null, storageKey: "tenants/t/x" } as never,
      "https://s/sig"
    );
    expect(Object.keys(dto).sort()).toEqual([...EXERCISE_IMAGE_DTO_KEYS].sort());
    expect(galleryAlt("  Paso  inicial ", "Puente", 0)).toBe("Paso inicial");
    expect(galleryAlt(null, "Puente", 1)).toBe("Puente, paso 2");
    expect(gallerySlideLabel(0, 3)).toBe("Paso 1 de 3");
  });
});

// ─── Contrato de imágenes (soporte de EJ-IMG) ─────────────────────────────────────────────────────────────────────

describe("[EJ-K6] reglas de imagen del server = M31 y C-EJ2", () => {
  it("clave armada por el server con el prefijo del CHECK; ids raros tiran", () => {
    expect(M31).toContain(`starts_with("storageKey", 'tenants/' || "tenantId" || '/exercises/' || "exerciseId" || '/')`);
    const key = exerciseImageStorageKey("t1", "e1", "img1");
    expect(key).toBe("tenants/t1/exercises/e1/img1.jpg");
    expect(key.length).toBeLessThanOrEqual(200);
    expect(() => exerciseImageStorageKey("t1", "../e1", "img1")).toThrow();
    expect(() => exerciseImageStorageKey("t1", "e1", "a/b")).toThrow();
  });

  it("proporción y ancho del server; tope de 10 y primera posición libre", () => {
    expect(isExerciseImageAspectOk(1080, 1350)).toBe(true);
    expect(isExerciseImageAspectOk(1081, 1350)).toBe(true); // |5405 − 5400| = 5
    expect(isExerciseImageAspectOk(1082, 1350)).toBe(false);
    expect(isExerciseImageAspectOk(1350, 1080)).toBe(false);
    expect(isExerciseImageAspectOk(400, 500)).toBe(false);
    expect(isExerciseImageAspectOk(2164, 2705)).toBe(false);
    expect(M31).toContain(`CHECK ("position" BETWEEN 0 AND 9)`);
    expect(firstFreeImagePosition([0, 1, 3])).toBe(2);
    expect(firstFreeImagePosition([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toBeNull();
    expect(firstFreeImagePosition([])).toBe(0);
  });

  it("reorden: mismo conjunto o nada; epígrafe = CHECK", () => {
    expect(isSameImageSet(["a", "b", "c"], ["c", "a", "b"])).toBe(true);
    expect(isSameImageSet(["a", "b"], ["a", "x"])).toBe(false);
    expect(isSameImageSet(["a", "b"], ["a", "a"])).toBe(false);
    expect(isSameImageSet(["a", "b"], ["a"])).toBe(false);
    expect(ReorderExerciseImagesInput.safeParse({ exerciseId: "e", orderedIds: ["a", "a"] }).success).toBe(false);
    expect(M31).toContain(`char_length("caption") <= 140 AND btrim("caption") <> ''`);
    expect(UpdateExerciseImageCaptionInput.parse({ id: "i", caption: "   " }).caption).toBeNull();
    expect(UpdateExerciseImageCaptionInput.safeParse({ id: "i", caption: "x".repeat(141) }).success).toBe(false);
  });
});
