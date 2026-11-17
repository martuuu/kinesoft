import "server-only";

/**
 * F1 EJ-IMG (W1; `wip-20/bc-design-f1.md` C-EJ2, C-EJ3, C-EJ4): piezas server-only de las imágenes 4:5 de los
 * ejercicios PROPIOS (`ExerciseImage`, M31). Las usan las actions (`lib/exercise-images.ts`) y los lectores: la lectura
 * de la biblioteca (EJ-EX), el portal (EJ-PORT) y el link público (EJ-PUB).
 *
 * Firma (C-EJ4), mismo molde que `signExerciseMedia` (lib/exercise-media-internal.ts, fuga E0 de S02m):
 *   - Este módulo NO es una action (sin action-id): nadie lo llama por RPC.
 *   - Se firma por id de imagen o por ejercicio, SIEMPRE con `where: { …, tenantId }` a mano: la clave sale de la FILA,
 *     nunca de un parámetro. Ninguna función de acá recibe una clave.
 *   - Antes de firmar se re-chequea que la clave sea del prefijo de ESA fila (`tenants/<t>/exercises/<e>/`): el CHECK
 *     de M31 ya lo exige, esto es la segunda barrera si una fila se tocó a mano (mismo criterio que `isUserPhotoKeyFor`).
 *   - TTL por superficie (`EXERCISE_IMAGE_SIGN_TTL`): 3600 s el staff (el editor queda abierto un rato), 600 s el portal
 *     y el link público (superficies más expuestas: una URL copiada deja de servir en 10 minutos).
 *   - NO decide si quien mira puede ver el ejercicio: eso lo resuelve el caller ANTES de pedir la firma (gate de la
 *     biblioteca, compartido vivo del portal, resolver del link). Por eso va por el canal service (`prismaService`): el
 *     portal y el link no tienen Actor ni GUC de tenant, y el `tenantId` explícito es la barrera (como en prod, donde la
 *     conexión de la app también es BYPASSRLS).
 */
import type { Prisma } from "@prisma/client";
import { prismaService } from "@/lib/db";
import { getMemberAccess } from "@/lib/authz";
import { readImageInfo } from "@/lib/file-sniff";
import { logger } from "@/lib/logger";
import { storageSign } from "@/lib/storage-internal";
import { modulesFor, moduleDeniedCopy } from "@/lib/tenant-modules";
import { stripImageMetadata } from "@/lib/user-photo-logic";
import { canEditOwnExercises } from "@/lib/exercises-types";
import { canSeeExercise, exerciseManageVerdict, type ExerciseViewer } from "@/lib/exercise-audience";
import { exerciseAuthorStatesInTx } from "@/lib/exercise-audience-internal";
import type { Actor } from "@/lib/session";
import {
  EXERCISE_IMAGE_BUCKET,
  EXERCISE_IMAGE_COPY,
  EXERCISE_IMAGE_LIMITS,
  EXERCISE_IMAGE_LOCK_PREFIX,
  EXERCISE_IMAGE_OG,
  EXERCISE_IMAGE_SIGN_TTL,
  exerciseImageStoragePrefix,
  isExerciseImageAspectOk,
  toExerciseImageDTO,
  type ExerciseImageDTO,
  type ExerciseImageSignSurface,
  type ExerciseImageStoredMime,
} from "@/lib/exercise-images-types";

/** Lo que solo dice el server (el resto del copy vive en `EXERCISE_IMAGE_COPY`, que también lee el cliente). */
export const EXERCISE_IMAGE_SERVER_COPY = {
  forbidden: "Las imágenes de los ejercicios propios las cargan el Titular y los profesionales.",
  missing: "Elegí una imagen.",
  fake: "El archivo no es lo que dice ser.",
  noStorage: "Las imágenes no se pueden guardar en este entorno.",
  invalid: "Datos inválidos.",
} as const;

// ─── Permisos (C-EJ3, D-EJ-1) ──────────────────────────────────────────────────────────────────────────────────────

/**
 * ¿El actor puede editar los ejercicios propios y sus imágenes? D-EJ-1: el Titular (`OWNER`, atienda o no) y todo
 * PROFESIONAL (el co-titular es un PRACTITIONER con `grantCoOwner`, así que entra por el rol). La Secretaria
 * (ASSISTANT), Facturación y el Administrador/a no: el contenido del ejercicio es material clínico que le llega al
 * paciente. Soporte tampoco (`getMemberAccess` → null: no es miembro).
 * Devuelve el copy del corte, o null si puede seguir. El módulo `ejercicios` va primero: sin él el copy es el del módulo.
 */
export async function ownExerciseEditorError(actor: Actor): Promise<string | null> {
  if (!modulesFor(actor.entitlements).has("ejercicios")) return moduleDeniedCopy(actor.entitlements, "ejercicios");
  if (actor.support) return EXERCISE_IMAGE_SERVER_COPY.forbidden;
  // El mismo predicado que editar/archivar el ejercicio (EJ-EX): una sola regla para el ejercicio y sus imágenes.
  if (!canEditOwnExercises(await getMemberAccess(actor))) return EXERCISE_IMAGE_SERVER_COPY.forbidden;
  return null;
}

// ─── Autor y audiencia (CF6a · EJP-IMG, C-EJP5 de `wip-20/cf6-design-a.md` §A.4) ──────────────────────────────────

/** Lo que la regla necesita del ejercicio (se pide en el `select` de la lectura que la action ya hacía). */
export type ExerciseImageManageRow = { tenantId: string | null; audience: string; createdById: string | null };

/**
 * ¿Este viewer puede cambiar las imágenes de este ejercicio propio? (ADR-053). Se suma DESPUÉS de
 * `ownExerciseEditorError` (rol + módulo), dentro de la tx de la action:
 *   - `"hidden"`: no lo ve (el «Solo yo» de un colega). La action responde EXACTAMENTE como si el id no existiera
 *     (`notOwn` en alta/reorden, `notFound` en borrar/epígrafe): nunca confirma que existe;
 *   - `"notAuthor"`: lo ve pero no lo administra (`exerciseManageVerdict`, C-EJP3 con D-CF6-A24: un Profesional sobre
 *     lo ajeno, o el Titular/Co-titular cuando el autor sigue en el equipo);
 *   - `null`: puede seguir.
 * Sentencias: 0 para el autor, para quien no ve todo y para un ejercicio sin autor; +1 (`exerciseAuthorStatesInTx`)
 * SOLO si el viewer es Titular o Co-titular y el ejercicio tiene otro autor (C-EJP5).
 */
export async function exerciseImageManageErrorInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  viewer: ExerciseViewer,
  row: ExerciseImageManageRow,
): Promise<"hidden" | "notAuthor" | null> {
  if (!canSeeExercise(viewer, row)) return "hidden";
  const author = row.createdById;
  const needsAuthor = viewer.seesAll && author !== null && author !== viewer.userId;
  const state = needsAuthor ? (await exerciseAuthorStatesInTx(tx, tenantId, [author])).get(author) ?? null : null;
  return exerciseManageVerdict(viewer, row, state).ok ? null : "notAuthor";
}

// ─── Validación de los bytes (C-EJ2, en este orden) ────────────────────────────────────────────────────────────────

const DECLARED_IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/pjpeg", "image/png"]);

export type ExerciseImageCheck =
  | { ok: true; bytes: Uint8Array; mime: ExerciseImageStoredMime; width: number; height: number }
  | { ok: false; error: string };

/**
 * Valida y limpia una imagen ANTES de subir nada (C-EJ2). Orden literal del contrato:
 *   1. ≤ 1,5 MB (el CHECK de la base deja 2 MiB: el margen es para el multipart dentro del body de 4,5 MB);
 *   2. `readImageInfo` + magic bytes = MIME declarado (un SVG/HTML/HEIC con `type: image/jpeg` es «no es lo que dice
 *      ser»; un PNG declarado como JPEG, también). MIME vacío (algunos navegadores no lo mandan) → mandan los bytes;
 *      2b. solo JPEG (ZA-2): un PNG legítimo (declarado PNG o sin type) → `badType`;
 *   3. proporción 4:5 (`|w·5 − h·4| ≤ 5`) y ancho 480-2160 (`isExerciseImageAspectOk`): el tope de ancho no es
 *      estético, corta la bomba de descompresión (1,5 MB de JPEG puede declarar 60000 px y cada paciente lo
 *      decodificaría en el celular);
 *   4. `stripImageMetadata` (EXIF con GPS de la foto del celular, XMP, comentarios y bytes pegados después del EOI: el
 *      link público la sirve a cualquiera) y nueva lectura: lo que se guarda es lo que se validó.
 * PURA (sin I/O): la prueba la integración de las actions ([EJ-IMG1], [EJ-IMG2]).
 */
export function checkExerciseImageBytes(raw: Uint8Array, declaredMime: string): ExerciseImageCheck {
  if (!raw || raw.length === 0) return { ok: false, error: EXERCISE_IMAGE_SERVER_COPY.missing };
  if (raw.length > EXERCISE_IMAGE_LIMITS.maxBytes) return { ok: false, error: EXERCISE_IMAGE_COPY.tooBig };
  const declared = (declaredMime ?? "").trim().toLowerCase();
  if (declared && !DECLARED_IMAGE_MIMES.has(declared)) return { ok: false, error: EXERCISE_IMAGE_COPY.badType };
  const info = readImageInfo(raw);
  if (!info) return { ok: false, error: declared ? EXERCISE_IMAGE_SERVER_COPY.fake : EXERCISE_IMAGE_COPY.badType };
  if (declared && (declared === "image/png") !== (info.mime === "image/png")) {
    return { ok: false, error: EXERCISE_IMAGE_SERVER_COPY.fake };
  }
  // ZA-2 (W1-REV-7 / EJ-IMG-H3): el recorte SIEMPRE manda JPEG y la clave del server termina en `.jpg` (C-EJ2). Un PNG
  // solo llega por RPC (1,5 MB sin pérdida, Content-Type que no coincide con la extensión, OG más pesada: EJ-E2E-2): se
  // rechaza. Va DESPUÉS del chequeo de arriba para que «PNG con type JPEG» siga siendo «no es lo que dice ser». La base
  // lo sigue admitiendo (`ExerciseImage_mime_check` de M31 no se toca: aditivo).
  if (info.mime !== "image/jpeg") return { ok: false, error: EXERCISE_IMAGE_COPY.badType };
  if (!isExerciseImageAspectOk(info.width, info.height)) return { ok: false, error: EXERCISE_IMAGE_COPY.badAspect };
  const bytes = stripImageMetadata(raw, info.mime);
  const again = bytes ? readImageInfo(bytes) : null;
  if (!bytes || !again || again.mime !== info.mime || again.width !== info.width || again.height !== info.height) {
    return { ok: false, error: EXERCISE_IMAGE_SERVER_COPY.fake };
  }
  return { ok: true, bytes, mime: info.mime, width: info.width, height: info.height };
}

// ─── Miniatura OG (DEC-OGU, decisión 6 de Martin) ──────────────────────────────────────────────────────────────────

export type ExerciseOgThumbCheck = { ok: true; bytes: Uint8Array } | { ok: false; error: string };

/**
 * Valida la tarjeta OG (`EXERCISE_IMAGE_OG`) con el MISMO rigor que la foto, aunque la arme nuestro recorte: el
 * cliente es del usuario y la OG se sirve sin login a quien tenga el link (y al crawler de WhatsApp).
 *   1. no vacía y ≤ 200 KiB (es lo que se sirve tal cual: el tope ES la meta de peso de la vista previa);
 *   2. magic bytes JPEG y MIME declarado coherente (vacío → mandan los bytes); PNG/SVG/HEIC → rechazo;
 *   3. medida EXACTA 1200×630 (no hay redondeo: el canvas la fija), que además corta la bomba de descompresión;
 *   4. sin metadatos (`stripImageMetadata`) y nueva lectura: lo que se guarda es lo que se validó.
 * Un solo copy (`ogBad`) para todo: solo lo ve una subida por RPC o un cliente roto. PURA (sin I/O).
 */
export function checkExerciseOgThumbBytes(raw: Uint8Array, declaredMime: string): ExerciseOgThumbCheck {
  const bad = { ok: false as const, error: EXERCISE_IMAGE_COPY.ogBad };
  if (!raw || raw.length === 0 || raw.length > EXERCISE_IMAGE_OG.maxBytes) return bad;
  const declared = (declaredMime ?? "").trim().toLowerCase();
  if (declared && declared !== "image/jpeg" && declared !== "image/jpg" && declared !== "image/pjpeg") return bad;
  const info = readImageInfo(raw);
  if (!info || info.mime !== "image/jpeg") return bad;
  if (info.width !== EXERCISE_IMAGE_OG.width || info.height !== EXERCISE_IMAGE_OG.height) return bad;
  const bytes = stripImageMetadata(raw, "image/jpeg");
  const again = bytes ? readImageInfo(bytes) : null;
  if (!bytes || !again || again.mime !== "image/jpeg" || again.width !== info.width || again.height !== info.height) return bad;
  return { ok: true, bytes };
}

// ─── Lock de la ingesta (C-EJ2) ────────────────────────────────────────────────────────────────────────────────────

export function exerciseImageLockKey(exerciseId: string): string {
  return `${EXERCISE_IMAGE_LOCK_PREFIX}${exerciseId}`;
}

/**
 * Serializa TODO lo que cambia posiciones de un ejercicio (alta, borrado con compactación, reorden). El único
 * `(exerciseId, position)` es DEFERRABLE (EJ-MIG-H2): una posición repetida recién falla al COMMIT, así que el árbitro
 * real es este lock + el re-conteo adentro, no la constraint.
 */
export async function lockExerciseImagesInTx(tx: Prisma.TransactionClient, exerciseId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${exerciseImageLockKey(exerciseId)}, 0))`;
}

// ─── Firma (C-EJ4) ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Segunda barrera del CHECK de M31: la clave es del prefijo de ESA fila, corta y sin `..`. */
export function isExerciseImageKeyFor(tenantId: string, exerciseId: string, key: string): boolean {
  if (typeof key !== "string" || key.length > 200 || key.includes("..")) return false;
  return key.startsWith(exerciseImageStoragePrefix(tenantId, exerciseId));
}

const ROW_SELECT = {
  id: true,
  exerciseId: true,
  position: true,
  width: true,
  height: true,
  caption: true,
  storageKey: true,
} as const;
type SignRow = Prisma.ExerciseImageGetPayload<{ select: typeof ROW_SELECT }>;

type Db = Pick<Prisma.TransactionClient, "exerciseImage">;

async function signRow(tenantId: string, row: SignRow, surface: ExerciseImageSignSurface): Promise<string | null> {
  if (!isExerciseImageKeyFor(tenantId, row.exerciseId, row.storageKey)) {
    // Nunca la clave en el log (lleva tenantId/exerciseId en claro, pero es la regla del módulo de Storage).
    logger.error("exercise_image.bad_key", { imageId: row.id });
    return null;
  }
  const signed = await storageSign(EXERCISE_IMAGE_BUCKET, row.storageKey, EXERCISE_IMAGE_SIGN_TTL[surface]);
  return signed.ok ? signed.data : null;
}

/**
 * URL firmada de UNA imagen por su id (C-EJ4). null = id de otro consultorio o inexistente, clave fuera de prefijo,
 * Storage sin configurar o caído (el error ya quedó logueado en `storage-internal`).
 */
export async function signExerciseImage(
  tenantId: string,
  imageId: string,
  surface: ExerciseImageSignSurface,
  db: Db = prismaService,
): Promise<string | null> {
  if (!tenantId || typeof imageId !== "string" || imageId.length === 0) return null;
  const row = await db.exerciseImage.findFirst({ where: { id: imageId, tenantId }, select: ROW_SELECT });
  return row ? signRow(tenantId, row, surface) : null;
}

export type ListSignedImagesOpts = {
  /**
   * El EDITOR del staff necesita el conjunto COMPLETO aunque una firma falle: el reorden exige exactamente los ids
   * actuales (C-EJ2) y una imagen cuyo objeto se perdió tiene que poder borrarse. Con `true` esas vuelven con
   * `url: ""` (la UI pinta un placeholder); sin él (galerías del portal, del link y del detalle) se omiten.
   */
  keepUnsigned?: boolean;
  db?: Db;
};

/**
 * Imágenes de VARIOS ejercicios de un consultorio, firmadas y en orden de `position` (para listas: portal, biblioteca).
 * Una sola lectura; las firmas van en paralelo (≤ 10 por ejercicio). Ejercicios sin imágenes → lista vacía.
 */
export async function listSignedExerciseImagesByExercise(
  tenantId: string,
  exerciseIds: readonly string[],
  surface: ExerciseImageSignSurface,
  opts: ListSignedImagesOpts = {},
): Promise<Map<string, ExerciseImageDTO[]>> {
  const out = new Map<string, ExerciseImageDTO[]>();
  const ids = [...new Set(exerciseIds.filter((id) => typeof id === "string" && id.length > 0))];
  for (const id of ids) out.set(id, []);
  if (!tenantId || ids.length === 0) return out;
  const db = opts.db ?? prismaService;
  const rows = await db.exerciseImage.findMany({
    where: { tenantId, exerciseId: { in: ids } },
    orderBy: [{ exerciseId: "asc" }, { position: "asc" }],
    select: ROW_SELECT,
  });
  const urls = await Promise.all(rows.map((r) => signRow(tenantId, r, surface)));
  let unsigned = 0;
  rows.forEach((r, i) => {
    const url = urls[i];
    if (!url) {
      unsigned++;
      if (!opts.keepUnsigned) return;
    }
    out.get(r.exerciseId)!.push(toExerciseImageDTO(r, url ?? ""));
  });
  if (unsigned > 0) logger.warn("exercise_image.unsigned", { tenantId, surface, count: unsigned });
  return out;
}

/** Las imágenes de UN ejercicio del consultorio, firmadas y en orden (ver `listSignedExerciseImagesByExercise`). */
export async function listSignedExerciseImages(
  tenantId: string,
  exerciseId: string,
  surface: ExerciseImageSignSurface,
  opts: ListSignedImagesOpts = {},
): Promise<ExerciseImageDTO[]> {
  const map = await listSignedExerciseImagesByExercise(tenantId, [exerciseId], surface, opts);
  return map.get(exerciseId) ?? [];
}
