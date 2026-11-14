"use server";

/**
 * Patient files — Archivos tab on the EHR.
 *
 * Storage strategy:
 *  - **Supabase Storage** when `NEXT_PUBLIC_SUPABASE_URL` is configured.
 *    Files land in the `patient-files` bucket under `<tenantId>/<patientId>/<fileId>`.
 *  - **Local stub** otherwise — only metadata is persisted. Download/view
 *    is disabled, but the table flow (list / add metadata / delete) is
 *    exercised end-to-end so the UI can be developed without S3.
 *
 * The DB row is the source of truth for visibility. BC4 (C-ARC9): ya no se
 * borra nada en duro: «Archivar» estampa `archivedAt` en la fila y el objeto
 * queda en el bucket, sin URL firmada, hasta restaurarlo (ver más abajo).
 *
 * Acceso (A2b-S-vis, 30-sep): los archivos son HC (estudios, derivaciones,
 * consentimientos). Antes solo se chequeaba el tenant, así que un profesional
 * con acceso BÁSICO al paciente (no asignado ni compartido) listaba, subía,
 * borraba y DESCARGABA los estudios de pacientes ajenos. Ahora las cuatro
 * acciones exigen `patientAccessFor === "full"` (OWNER/ADMIN siempre lo
 * tienen). Decisión del dueño: acceso básico = solo ver nombre/hora/servicio.
 *
 * Storage por service role (S02m, fuga E0): antes se subía, firmaba y borraba
 * con el JWT del usuario (`getSupabaseServerClient`), o sea que la barrera real
 * del bucket eran las policies de `storage.objects`, no verificadas en prod. Con
 * una policy abierta a `authenticated`, cualquier usuario bajaba estudios de
 * otro tenant directo contra la API de Storage salteando estos gates. Ahora
 * todo pasa por `lib/storage-internal.ts` (service role) y la ÚNICA puerta son
 * los gates de acá (intactos); los buckets quedan privados y sin policies.
 * Las claves siempre salen de la fila `PatientFile`, nunca del cliente.
 *
 * BC2 · HC por registro (M32, ADR-046) · sesión R-FILE (W2), lecturas R17-R20 e I9 de bc-design-hcr §0.1. Desde BC2
 * `full` es acceso a los DATOS del paciente (C-HCR1) y ya no abre los archivos de otro: un archivo es de su AUTOR
 * (`PatientFile.authorPractitionerId`, C-HCR2) y se ve solo si el resolver único (`lib/clinical-visibility-*`, C-HCR3)
 * lo deja (autor, atajo AUTHOR o CUSTODY de él, o grant FILE sobre ese archivo). Por eso:
 *   - listar / descargar: gate de datos (`full`) Y resolver; lo que el resolver no deja ver responde como «no
 *     encontrado» (ni el nombre ni la existencia salen: el nombre puede ser PHI);
 *   - subir: `clinicalWriteError` (escribir HC PROPIA: `full` + profesional del actor) y el autor es ese profesional.
 *     La Secretaria, Facturación, el Titular sin agenda y soporte siguen sin subir (C-HCR10). El autor NO se cambia
 *     nunca después del alta (W0-REV-1; lo vigila `tests/unit/hcr-author-immutable.test.ts`);
 *   - borrar: solo el autor o su custodio (como anular una ficha, EV2-D15). Hasta BC4, con un grant FILE la FK RESTRICT
 *     lo impedía («Se compartió: queda en la HC», D-HCR-7).
 *
 * BC4 W2 · ARC-FILE (M34, ADR-050; `wip-20/bc-design-arc.md` §A-6, C-ARC4 (c), C-ARC6 (4), C-ARC7, C-ARC9):
 *   - «Eliminar» pasa a ser ARCHIVAR (`archivePatientFile`): un UPDATE con CAS (`archivedAt IS NULL`) + audit
 *     `patientFile.archive` con solo `{ patientId }` en la misma tx. NO toca Storage: el `deleteMany` viejo borraba
 *     primero el objeto y, si el DELETE fallaba (FK de un grant, solo lectura, carrera), quedaba la fila sin estudio.
 *     Mismo gate que el borrado (autor o custodio, `patientFileGateInTx` de `lib/archived/patient-file.ts`, que es
 *     también el de restaurar). `deletePatientFile` delega y queda `@deprecated` hasta ZF1;
 *   - uno COMPARTIDO se archiva (D-HCR-7 resuelto, D-ARC-5): los grants FILE quedan vivos, pero cada lector de acá
 *     filtra `archivedAt IS NULL`, así que ni el destinatario ni el autor lo ven ni lo bajan hasta que se restaura;
 *   - archivado = no se descarga (`getDownloadUrl` → «Archivo no encontrado.», sin firmar ni auditar, D-ARC-6);
 *   - `storageRemove` del bucket queda solo en el rollback del alta y en `discardObject` (`[ARC-G4b]`).
 */
import { revalidatePath } from "next/cache";
import { randomBytes } from "node:crypto";
import { PatientFileCategory } from "@prisma/client";
import { runWithRls } from "@/lib/rls";
import { getActor, writableError } from "@/lib/session";
import { auditInTx, auditSecurityEvent } from "@/lib/audit";
import { reportError } from "@/lib/error-report";
import type { ActionResult } from "@/lib/validation";
import {
  isStorageConfigured,
  storageCreateSignedUpload,
  storageMove,
  storageReadHead,
  storageRemove,
  storageSign,
  storageStat,
  storageUpload,
} from "@/lib/storage-internal";
import { patientAccessFor } from "@/lib/visibility";
import { clinicalWriteError } from "@/lib/patient-access-internal";
import { fileVisibleSql, loadClinicalScope } from "@/lib/clinical-visibility-internal";
import { displayMemberName } from "@/lib/display-name";
// ORDEN A PROPÓSITO (ARC-FILE-H1): el núcleo ANTES que el área. `lib/archive-internal.ts` importa el área para `AREAS`
// y el área importa del núcleo; si el área entrara primero, `AREAS` se armaría con `patientFileArea` sin inicializar.
import { archiveStamp, auditArchiveInTx } from "@/lib/archive-internal";
import {
  listArchivedFilesOfPatientInTx,
  patientFileGateInTx,
  patientFileManageable,
  patientFileVisible,
} from "@/lib/archived/patient-file";
import { ARCHIVE_COPY, type ArchiveDone, type ArchivedRow } from "@/lib/archive-types";
import { headMatchesMime } from "@/lib/file-sniff";
import { rateLimit } from "@/lib/rate-limit";
import { makePatientFileUploadToken, readPatientFileUploadToken } from "@/lib/patient-file-upload-token";
import {
  PATIENT_FILE_MAX_BYTES,
  PATIENT_FILE_UPLOAD_TTL_S,
  type PatientFileUploadClaims,
  type PatientFileUploadTicket,
} from "@/lib/files-types";
import type { DbClient } from "@/lib/rls";
import type { Actor } from "@/lib/session";

const BUCKET = "patient-files";

/**
 * Allow-list of MIME types we accept on the Archivos tab. Anything outside
 * this list is rejected at upload time so the signed download URL can never
 * render arbitrary HTML / SVG / JS in the browser tab.
 *
 * T4 FC-2f: la lista no cambia, pero el MIME ya no se cree: los primeros bytes tienen que ser de una familia que ese
 * MIME acepta (`PATIENT_FILE_MIME_FAMILIES` de `lib/file-sniff.ts`, que tiene exactamente estas claves). Antes un HTML
 * con `type: "application/pdf"` pasaba.
 */
const ALLOWED_MIME = new Set<string>([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "video/mp4",
  "video/quicktime",
  "audio/mpeg",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const SAFE_EXT_RE = /^[a-z0-9]{1,8}$/;

const ALLOWED_CATEGORIES = new Set<string>([
  "REPORT",
  "DERIVATION",
  "CONSENT",
  "IMAGE",
  "RECEIPT",
  "OTHER",
]);

import type { PatientFileRow } from "@/lib/files-types";

// Mismo admin client que usan las operaciones (ver `isStorageConfigured`).
function storageEnabled() {
  return isStorageConfigured();
}

/** `patientAccessFor` devuelve "none" para ids de otro tenant o inexistentes. */
async function hasFullAccess(actor: Actor, patientId: string, tx: DbClient) {
  return (await patientAccessFor(actor, patientId, tx)) === "full";
}

/** Fila de `listPatientFiles` (una sentencia: archivo + nombre del autor + «ya compartido»). */
type ListedFileRow = {
  id: string;
  patientId: string;
  authorPractitionerId: string | null;
  name: string;
  mime: string;
  sizeBytes: number;
  category: PatientFileCategory;
  description: string | null;
  createdAt: Date;
  storageKey: string;
  authorFullName: string | null;
  authorIsMember: boolean;
  shared: boolean;
};

const NO_ACCESS = "No tenés acceso completo a este paciente.";
// BC2 (C-HCR2/C-HCR3): un archivo que el resolver no deja ver responde igual que uno que no existe (ni nombre ni autor).
const FILE_NOT_FOUND = "Archivo no encontrado.";
// BC2: gestionar es del autor o su custodio (como anular una ficha ajena, EV2-D15); con un grant solo se lee (PA-4).
// BC4: «borrar» pasó a «archivar» (el compartido ya no se rechaza: D-HCR-7 resuelto por D-ARC-5).
const NOT_FILE_AUTHOR = "Solo puede archivar este archivo el profesional que lo cargó.";
const TOO_BIG = "El archivo no puede superar 25 MB.";
const BAD_TYPE = "Tipo de archivo no permitido.";
// T4-Z (revisor b): «no es lo que dice ser» no le decía al profesional qué pasó ni si se subió algo.
const FAKE_FILE = "El contenido del archivo no coincide con su tipo (por ejemplo, un programa renombrado como PDF). No se subió.";

function safeExt(fileName: string): string {
  // Sanitise extension — only short alphanumerics, no traversal characters.
  const raw = (fileName.split(".").pop() ?? "bin").toLowerCase();
  return SAFE_EXT_RE.test(raw) ? raw : "bin";
}

export async function listPatientFiles(patientId: string): Promise<PatientFileRow[]> {
  const actor = await getActor();
  const out = await runWithRls(actor.tenantId, async (tx) => {
    // Básico/ajeno → lista vacía (mismo contrato que las otras lecturas de
    // HC con acceso insuficiente): ni siquiera nombres de archivo.
    if (!(await hasFullAccess(actor, patientId, tx))) return null;
    // BC2 (R17): `full` = datos; QUÉ archivos se ven lo decide el resolver en la MISMA consulta (C-HCR3: +1 sentencia
    // por request, la del scope; 0 si el actor no lee HC). Lo que no se ve no sale del server: ni nombre ni descripción.
    const scope = await loadClinicalScope(tx, actor, [patientId]);
    // BC2 W3 (INT-W3, handoff U-FILE 1): el autor («Cargado por…») y «ya compartido» (D-HCR-7) salen en la MISMA
    // sentencia. Con Prisma (`include: { author: { user } }`) eran +2 sentencias por request (sin `relationJoins`) y
    // C-HCR3 / `[HCR-R-FILE6]` permiten solo la del scope. `fileVisibleSql` es el espejo de `fileVisibleWhere`
    // (paridad `[HCR-P1]`). El nombre solo si el autor sigue siendo miembro (mismo criterio que los resúmenes por autor).
    // `shared` cuenta también los grants REVOCADOS (D-HCR-7: «ya compartido» no se olvida).
    // BC4 (C-ARC4 (c)): los archivados no salen, ni para el autor ni para el destinatario de un grant FILE (el grant
    // sigue vivo: al restaurar lo vuelve a ver). Los del autor/custodio están en `listArchivedPatientFiles`.
    const files = await tx.$queryRaw<ListedFileRow[]>`
      SELECT f."id", f."patientId", f."name", f."mime", f."sizeBytes", f."category"::text AS "category",
             f."description", f."createdAt", f."storageKey", f."authorPractitionerId",
             u."fullName" AS "authorFullName", (m."userId" IS NOT NULL) AS "authorIsMember",
             EXISTS (SELECT 1 FROM "ClinicalAccessGrant" g
                      WHERE g."tenantId" = f."tenantId" AND g."fileId" = f."id") AS "shared"
        FROM "PatientFile" f
        LEFT JOIN "Practitioner" pr ON pr."id" = f."authorPractitionerId" AND pr."tenantId" = f."tenantId"
        LEFT JOIN "Membership" m ON m."userId" = pr."userId" AND m."tenantId" = f."tenantId"
        LEFT JOIN "UserProfile" u ON u."id" = m."userId"
       WHERE f."tenantId" = ${actor.tenantId} AND f."patientId" = ${patientId} AND f."archivedAt" IS NULL
         AND ${fileVisibleSql(scope, "f")}
       ORDER BY f."createdAt" DESC, f."id" DESC`;
    return { scope, files };
  });
  if (!out) return [];
  const haveStorage = storageEnabled();
  return out.files.map((r) => ({
    id: r.id,
    name: r.name,
    mime: r.mime,
    sizeBytes: r.sizeBytes,
    category: r.category,
    description: r.description,
    createdAt: r.createdAt,
    hasDownload: haveStorage && !r.storageKey.startsWith("stub:"),
    // BC4: «puede archivarlo» (el campo conserva el nombre de BC2; la UI de W3 dice «Archivar»).
    canDelete: patientFileManageable(out.scope, r),
    authorPractitionerId: r.authorPractitionerId,
    authorName: r.authorPractitionerId && r.authorIsMember ? displayMemberName(r.authorFullName) : null,
    mine: r.authorPractitionerId !== null && r.authorPractitionerId === out.scope.viewerPractitionerId,
    shared: r.shared,
  }));
}

/**
 * Upload accepts a FormData with `file` (a Blob) + metadata. Server
 * action so it streams through `next-server` without an extra round
 * trip.
 */
export async function uploadPatientFile(
  patientId: string,
  formData: FormData
): Promise<ActionResult<{ id: string }>> {
  const actor = await getActor();
  // BO-Z (A1): el corte de solo lectura va ANTES de Storage. `runWithRls` frena el INSERT de la fila, pero la
  // subida al bucket va por service role fuera de la tx: sin este corte un consultorio en solo lectura (enforce)
  // o una sesión de soporte dejaba el objeto subido y lo borraba recién en el catch.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  // BC2 (R20): subir = escribir HC PROPIA (`full` + profesional del actor, C-HCR1). Mismos mensajes que antes; quien no
  // atiende (Secretaria, Facturación, Titular sin agenda) es `admin` y sigue sin subir (C-HCR10).
  const denied = await runWithRls(actor.tenantId, (tx) => clinicalWriteError(actor, patientId, tx));
  if (denied) return { ok: false, error: denied };
  const authorPractitionerId = actor.practitionerId;
  if (!authorPractitionerId) return { ok: false, error: NO_ACCESS };

  const file = formData.get("file");
  const rawCategory = String(formData.get("category") ?? "OTHER");
  const category: PatientFileCategory = (ALLOWED_CATEGORIES.has(rawCategory)
    ? rawCategory
    : "OTHER") as PatientFileCategory;
  // PV · HD-3: Next expone todo export de un "use server" como RPC; `formData.get` puede devolver un File (el cast
  // `as string` lo dejaba pasar a Prisma) o un string de megas (límite de body 4.5mb). Solo string, trim, ≤500.
  const rawDescription = formData.get("description");
  const description =
    typeof rawDescription === "string" ? rawDescription.trim().slice(0, 500) || undefined : undefined;
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: "Adjuntá un archivo." };
  }
  if (file.size > PATIENT_FILE_MAX_BYTES) {
    return { ok: false, error: TOO_BIG };
  }
  // MIME allow-list — protects the signed download URL from rendering
  // arbitrary HTML / SVG. Browsers honour the stored Content-Type when
  // serving a Supabase Storage signed URL inline.
  const mime = (file.type || "application/octet-stream").toLowerCase();
  if (!ALLOWED_MIME.has(mime)) {
    return { ok: false, error: BAD_TYPE };
  }
  // FC-2f: magic bytes ANTES de subir (también en modo stub, así dev se porta igual que prod).
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  if (!headMatchesMime(mime, head)) {
    return { ok: false, error: FAKE_FILE };
  }

  const id = randomBytes(12).toString("hex");
  let storageKey = `stub:${id}`;

  let uploaded = false;
  if (storageEnabled()) {
    storageKey = `${actor.tenantId}/${patientId}/${id}.${safeExt(file.name)}`;
    const buf = new Uint8Array(await file.arrayBuffer());
    const up = await storageUpload(BUCKET, storageKey, buf, mime);
    if (!up.ok) return { ok: false, error: "No pudimos subir el archivo." };
    uploaded = true;
  }

  let row;
  try {
    row = await runWithRls(actor.tenantId, (tx) => tx.patientFile.create({
      data: {
        tenantId: actor.tenantId,
        patientId,
        uploaderId: actor.userId ?? undefined,
        // BC2 (C-HCR2): el autor clínico es el profesional que sube. Se fija acá y no se cambia nunca (W0-REV-1).
        authorPractitionerId,
        // HD-3: el nombre lo elige el cliente; se guarda acotado (la extensión de la clave sale de `safeExt`).
        name: file.name.slice(0, 255),
        mime,
        sizeBytes: file.size,
        storageKey,
        category,
        description,
      },
    }));
  } catch (e) {
    // Si el INSERT falla (paciente borrado en el medio, pool caído) el objeto
    // ya subido quedaría huérfano: PHI en el bucket sin fila que lo referencie
    // ni forma de encontrarlo. Best-effort: un fallo del remove queda logueado.
    if (uploaded) await storageRemove(BUCKET, [storageKey]);
    throw e;
  }

  revalidatePath(`/pacientes/${patientId}`);
  return { ok: true, data: { id: row.id } };
}

/**
 * BC4 (C-ARC9, D-ARC-6): «Archivar» un archivo del paciente. Un UPDATE con CAS (`archivedAt IS NULL`) y el audit
 * `patientFile.archive` (solo `{ patientId }`: nunca el nombre del archivo, C-ARC7) en la MISMA tx. No toca Storage: el
 * objeto queda en el bucket, sin URL firmada, hasta restaurarlo (`restoreArchived({ kind: "patientFile", id })`).
 * Mismo gate que el borrado de BC2: autor o custodio (`patientFileGateInTx`); un grant FILE hacia mí solo deja leer.
 * Un archivo compartido SE archiva (D-ARC-5): los grants quedan vivos e invisibles mientras esté archivado.
 * Devuelve `ArchiveDone` para el [Deshacer] del toast (W3).
 */
export async function archivePatientFile(id: string): Promise<ActionResult<ArchiveDone>> {
  const actor = await getActor();
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return { ok: false, error: FILE_NOT_FOUND };
  const out = await runWithRls(actor.tenantId, async (tx): Promise<ActionResult<ArchiveDone> & { patientId?: string }> => {
    const row = await tx.patientFile.findFirst({
      where: { id, tenantId: actor.tenantId },
      select: { id: true, patientId: true, authorPractitionerId: true, archivedAt: true },
    });
    if (!row) return { ok: false, error: FILE_NOT_FOUND };
    const gate = await patientFileGateInTx(tx, actor, row);
    if (gate === "basic") return { ok: false, error: NO_ACCESS };
    if (gate === "notfound") return { ok: false, error: FILE_NOT_FOUND };
    if (gate === "notauthor") return { ok: false, error: NOT_FILE_AUTHOR };
    if (row.archivedAt) return { ok: false, error: ARCHIVE_COPY.alreadyArchived };
    const stamp = archiveStamp(actor);
    const r = await tx.patientFile.updateMany({
      where: { id: row.id, tenantId: actor.tenantId, archivedAt: null },
      data: stamp,
    });
    // Doble clic / dos pestañas: el CAS deja ganar a uno solo; el otro ve que ya estaba.
    if (r.count !== 1) return { ok: false, error: ARCHIVE_COPY.alreadyArchived };
    await auditArchiveInTx(tx, {
      tenantId: actor.tenantId,
      actorId: actor.userId,
      kind: "patientFile",
      id: row.id,
      action: "archive",
      payload: { patientId: row.patientId },
    });
    return { ok: true, data: { kind: "patientFile", id: row.id, archivedAt: stamp.archivedAt.toISOString() }, patientId: row.patientId };
  });
  if (!out.ok) return out;
  revalidatePath(`/pacientes/${out.patientId}`);
  return { ok: true, data: out.data };
}

/**
 * @deprecated BC4: usar `archivePatientFile`. Queda hasta ZF1 (C-ARC6 (5)) para la UI vieja; archiva, nunca borra:
 * ni la fila ni el objeto de Storage (ni el audit `patientFile.delete` con el nombre del archivo).
 */
export async function deletePatientFile(id: string): Promise<ActionResult> {
  const r = await archivePatientFile(id);
  return r.ok ? { ok: true, data: undefined } : r;
}

/**
 * C-ARC3: los archivados de ESTE paciente que el actor gestiona (autor o custodio), para «Archivados (n)» al pie de
 * Archivos del perfil, con [Restaurar] (`restoreArchived({ kind: "patientFile", id, expectedArchivedAt: archivedAt })`).
 * Mismo gate de datos que `listPatientFiles` (sin `full` → lista vacía); el Titular no ve los ajenos (C-HCR2).
 */
export async function listArchivedPatientFiles(patientId: string): Promise<ArchivedRow[]> {
  const actor = await getActor();
  if (typeof patientId !== "string" || patientId.length === 0 || patientId.length > 64) return [];
  return runWithRls(actor.tenantId, async (tx) => {
    if (!(await hasFullAccess(actor, patientId, tx))) return [];
    const scope = await loadClinicalScope(tx, actor, [patientId]);
    return listArchivedFilesOfPatientInTx(tx, actor, scope, patientId);
  });
}

/** Server-side signed download URL — short-lived (10 min). */
export async function getDownloadUrl(id: string): Promise<ActionResult<{ url: string }>> {
  const actor = await getActor();
  const found = await runWithRls(actor.tenantId, async (tx) => {
    // BC4 (C-ARC9, D-ARC-6): un archivado no se descarga hasta restaurarlo: «no encontrado», sin firmar ni auditar.
    const row = await tx.patientFile.findFirst({
      where: { id, tenantId: actor.tenantId, archivedAt: null },
    });
    if (!row) return { kind: "notfound" as const };
    if (!(await hasFullAccess(actor, row.patientId, tx))) return { kind: "basic" as const };
    // BC2 (R18): sin el resolver no hay link (ni audit de descarga): lo que no se ve es «no encontrado».
    const scope = await loadClinicalScope(tx, actor, [row.patientId]);
    if (!patientFileVisible(scope, row)) return { kind: "notfound" as const };
    return { kind: "ok" as const, row };
  });
  if (found.kind === "notfound") return { ok: false, error: FILE_NOT_FOUND };
  if (found.kind === "basic") return { ok: false, error: NO_ACCESS };
  const row = found.row;
  if (!storageEnabled() || row.storageKey.startsWith("stub:")) {
    return { ok: false, error: "Storage no configurado en este entorno." };
  }
  // A2b-S-vis: el audit va ANTES de firmar. Antes se escribía después de
  // obtener la URL: si la función moría entre los dos pasos (timeout de
  // Vercel, audit perdido) quedaba una URL válida por 10 min sin rastro.
  // Registramos el INTENTO; si la firma falla queda un evento de más, nunca
  // uno de menos. PL-A (PL-D13): `auditSecurityEvent` (canal service, anda en
  // solo lectura) y falla CERRADO: sin audit no hay URL.
  try {
    await auditSecurityEvent({
      tenantId: actor.tenantId,
      actorId: actor.userId ?? undefined,
      action: "patientFile.download",
      entity: "PatientFile",
      entityId: id,
      payload: { name: row.name, patientId: row.patientId },
    });
  } catch (err) {
    reportError("patient_file.download_audit_failed", err, { fileId: id });
    return { ok: false, error: "No pudimos generar el link." };
  }
  const signed = await storageSign(BUCKET, row.storageKey, 600);
  if (!signed.ok) return { ok: false, error: "No pudimos generar el link." };
  return { ok: true, data: { url: signed.data } };
}

/*
 * ─── Subida firmada (T4 FC-2f, C-FC10; brief §24.8) ─────────────────────────────────────────────────────────────────
 * El tope de 25 MB de `uploadPatientFile` era inalcanzable: el body de una server action corta en 4,5 MB
 * (`next.config.mjs`). Ahora:
 *   1. `requestPatientFileUpload` valida tamaño, MIME y acceso ANTES de firmar, y firma un PUT a
 *      `pending/{tenant}/{fileId}` (fileId aleatorio del server) + un token HMAC con todo lo declarado.
 *   2. El navegador sube directo a Storage (XHR PUT con progreso; FC-4b), sin supabase-js en el bundle.
 *   3. `confirmPatientFileUpload`: token → re-gate (mismo usuario y consultorio, escribible, acceso completo) → replay
 *      (la fila ya existe con el id del token) → `storageStat` (tamaño y Content-Type contra el token) → 64 bytes con
 *      Range → magic bytes contra la allow-list → `move` a la clave final → INSERT. Si algo falla se borra el objeto y
 *      no queda fila: nunca hay PHI en el bucket sin una fila que la referencie (salvo lo que el cron barre en
 *      `pending/` a las 24 h: subidas abandonadas o confirmaciones que cayeron antes de limpiar).
 *
 * Interruptor `PATIENT_FILES_SIGNED_UPLOAD` (default prendido; `0`/`false`/`off` lo apaga): la API firmada de Storage
 * (CORS, `info()`, Range, `move`) recién se puede probar contra un Supabase real al final de T4. Apagado (o sin
 * Storage), `requestPatientFileUpload` devuelve `{ mode: "stub" }` y la UI vuelve a `uploadPatientFile` (≤4 MB).
 * `confirm` sigue andando con el interruptor apagado: lo ya subido con un token vigente se puede confirmar.
 */

const PENDING_PREFIX = "pending";
const MAX_FILE_NAME = 255;
const MAX_DESCRIPTION = 500;
const UPLOAD_EXPIRED = "La subida venció o no es válida. Volvé a subir el archivo.";
const UPLOAD_MISMATCH = "El archivo que llegó no coincide con el que elegiste. Volvé a subirlo.";
const UPLOAD_EMPTY = "El archivo llegó vacío. Volvé a subirlo.";
const UPLOAD_MISSING = "No encontramos el archivo subido. Volvé a subirlo.";
const UPLOAD_FAILED = "No pudimos guardar el archivo. Probá de nuevo.";
const UPLOAD_RATE_LIMITED = "Subiste muchos archivos seguidos. Esperá unos minutos y probá de nuevo.";
/**
 * T4Z-B2: subidas firmadas por usuario. Cada firma es un PUT de hasta 25 MB directo al bucket que, sin confirmar, queda
 * 24 h en `pending/` hasta que lo barre el cron: sin tope, una sesión robada (o un script) llenaba Storage de basura que
 * pagamos. 60 / 10 min cubre cargar todos los estudios de un paciente de una vez.
 */
const UPLOAD_RATE_LIMIT = { limit: 60, windowMs: 10 * 60_000 } as const;

function signedUploadSwitchOn(): boolean {
  const v = (process.env.PATIENT_FILES_SIGNED_UPLOAD ?? "").trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off");
}

/** Clave de la subida en curso. Solo la arma el server, con ids del server o del token firmado. */
function pendingKey(c: Pick<PatientFileUploadClaims, "tenantId" | "fileId">): string {
  return `${PENDING_PREFIX}/${c.tenantId}/${c.fileId}`;
}

function finalKey(c: Pick<PatientFileUploadClaims, "tenantId" | "patientId" | "fileId" | "fileName">): string {
  return `${c.tenantId}/${c.patientId}/${c.fileId}.${safeExt(c.fileName)}`;
}

/** `Content-Type` del objeto sin parámetros (`text/plain;charset=UTF-8` → `text/plain`). */
function baseMime(ct: string | null): string | null {
  return ct ? ct.split(";")[0].trim().toLowerCase() || null : null;
}

/** Best-effort: si el remove falla queda logueado en `storage-internal` y lo barre el cron de `pending/`. */
async function discardObject(key: string): Promise<void> {
  await storageRemove(BUCKET, [key]);
}

export async function requestPatientFileUpload(input: {
  patientId: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  category?: PatientFileCategory;
}): Promise<ActionResult<PatientFileUploadTicket>> {
  const actor = await getActor();
  // Mismo corte que `uploadPatientFile` (BO-Z A1): en solo lectura ni siquiera se firma una subida.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };

  const patientId = typeof input?.patientId === "string" ? input.patientId : "";
  const fileName = typeof input?.fileName === "string" ? input.fileName.trim() : "";
  const mime = typeof input?.mime === "string" ? input.mime.trim().toLowerCase() : "";
  const sizeBytes = input?.sizeBytes;
  const category: PatientFileCategory = (typeof input?.category === "string" && ALLOWED_CATEGORIES.has(input.category)
    ? input.category
    : "OTHER") as PatientFileCategory;
  // Tope y MIME antes de firmar (y antes de tocar la base): no se firma nada que después no se podría confirmar.
  if (!fileName || fileName.length > MAX_FILE_NAME) return { ok: false, error: "El nombre del archivo no es válido." };
  if (typeof sizeBytes !== "number" || !Number.isInteger(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, error: "Adjuntá un archivo." };
  }
  if (sizeBytes > PATIENT_FILE_MAX_BYTES) return { ok: false, error: TOO_BIG };
  if (!ALLOWED_MIME.has(mime)) return { ok: false, error: BAD_TYPE };
  if (!patientId) return { ok: false, error: "Paciente no encontrado." };

  // BC2 (R20): mismo gate que `uploadPatientFile` (HC PROPIA: `full` + profesional del actor).
  const denied = await runWithRls(actor.tenantId, (tx) => clinicalWriteError(actor, patientId, tx));
  if (denied) return { ok: false, error: denied };

  if (!signedUploadSwitchOn() || !storageEnabled()) return { ok: true, data: { mode: "stub" } };

  // Después de validar y del gate (un pedido inválido o sin acceso no gasta cupo) y antes de firmar.
  const rl = await rateLimit(`patient-file:upload:user:${actor.userId}`, UPLOAD_RATE_LIMIT);
  if (!rl.ok) return { ok: false, error: UPLOAD_RATE_LIMITED };

  const fileId = randomBytes(12).toString("hex");
  const claims = {
    tenantId: actor.tenantId,
    patientId,
    fileId,
    mime,
    sizeBytes,
    category,
    fileName,
    userId: actor.userId,
  };
  let confirmToken: string;
  try {
    confirmToken = makePatientFileUploadToken(claims);
  } catch {
    // Solo pasa con ids o nombres fuera de formato (p. ej. un nombre multibyte que no entra en 2048 caracteres).
    return { ok: false, error: "El nombre del archivo no es válido." };
  }
  const signed = await storageCreateSignedUpload(BUCKET, pendingKey(claims));
  if (!signed.ok) return { ok: false, error: "No pudimos preparar la subida. Probá de nuevo." };
  const expiresAt = new Date(Date.now() + PATIENT_FILE_UPLOAD_TTL_S * 1000).toISOString();
  return { ok: true, data: { mode: "signed", uploadUrl: signed.data.signedUrl, confirmToken, expiresAt } };
}

export async function confirmPatientFileUpload(input: {
  confirmToken: string;
  description?: string | null;
}): Promise<ActionResult<{ id: string; replayed: boolean }>> {
  // 1. Token. Adulterado, vencido o de otra etiqueta → rechazo SIN tocar Storage: sin un token válido no hay clave
  //    en la que confiar (y borrar «lo que dice» un token falso sería borrar a ciegas).
  const claims = readPatientFileUploadToken(input?.confirmToken);
  if (!claims) return { ok: false, error: UPLOAD_EXPIRED };

  // 2. Re-gate. El token es de un usuario y un consultorio: otro usuario (o la misma persona en otro consultorio
  //    activo) no lo puede usar, tampoco sin tocar Storage.
  const actor = await getActor();
  if (claims.tenantId !== actor.tenantId || claims.userId !== actor.userId) return { ok: false, error: UPLOAD_EXPIRED };
  // Solo lectura (o soporte): se corta antes de Storage como en el resto del archivo (BO-Z A1); el objeto pendiente
  // lo barre el cron.
  const readOnly = writableError(actor);
  if (readOnly) return { ok: false, error: readOnly };

  const description =
    typeof input?.description === "string" && input.description.trim()
      ? input.description.trim().slice(0, MAX_DESCRIPTION)
      : null;
  const pending = pendingKey(claims);

  // El acceso se re-chequea (pudo cambiar en los 15 min) y en la misma lectura se mira el replay.
  const gate = await runWithRls(actor.tenantId, async (tx) => {
    // BC2 (R20): mismo gate que al pedir la firma (HC PROPIA). El autor es el profesional de quien confirma, que es el
    // mismo usuario que pidió la firma (lo exige el token).
    const denied = await clinicalWriteError(actor, claims.patientId, tx);
    if (denied || !actor.practitionerId) return { kind: "denied" as const, error: denied ?? NO_ACCESS };
    const existing = await tx.patientFile.findFirst({
      where: { id: claims.fileId, tenantId: actor.tenantId, patientId: claims.patientId },
      select: { id: true },
    });
    return existing ? { kind: "replay" as const } : { kind: "ok" as const };
  });
  if (gate.kind === "denied") {
    // Solo se borra lo pendiente: si ya se había confirmado, la clave final es de la fila y no se toca.
    await discardObject(pending);
    return { ok: false, error: gate.error };
  }
  const authorPractitionerId = actor.practitionerId;
  if (!authorPractitionerId) return { ok: false, error: NO_ACCESS }; // no pasa: el gate ya lo exigió (estrecha el tipo)
  // 3. Replay: doble click, reintento después de un timeout. Mismo resultado, sin volver a tocar Storage.
  if (gate.kind === "replay") return { ok: true, data: { id: claims.fileId, replayed: true } };

  /** Falló algo después del replay: si otra confirmación ganó en paralelo, es un replay; si no, se limpia. */
  const failWith = async (error: string, keyToDiscard: string): Promise<ActionResult<{ id: string; replayed: boolean }>> => {
    if (await rowExists(actor.tenantId, claims)) return { ok: true, data: { id: claims.fileId, replayed: true } };
    await discardObject(keyToDiscard);
    return { ok: false, error };
  };

  // 4. Tamaño y Content-Type contra el token. El Content-Type importa tanto como los bytes: es con el que Storage
  //    sirve la URL firmada, y lo pone el PUT del cliente (podría decir `text/html` aunque el token diga PDF).
  const stat = await storageStat(BUCKET, pending);
  if (!stat.ok) return failWith(UPLOAD_FAILED, pending);
  if (!stat.data) {
    if (await rowExists(actor.tenantId, claims)) return { ok: true, data: { id: claims.fileId, replayed: true } };
    return { ok: false, error: UPLOAD_MISSING };
  }
  if (stat.data.sizeBytes === 0) return failWith(UPLOAD_EMPTY, pending);
  if (stat.data.sizeBytes !== claims.sizeBytes || stat.data.sizeBytes > PATIENT_FILE_MAX_BYTES) {
    return failWith(UPLOAD_MISMATCH, pending);
  }
  if (baseMime(stat.data.contentType) !== claims.mime) return failWith(UPLOAD_MISMATCH, pending);

  // 5. Magic bytes de los primeros 64 bytes contra lo que acepta el MIME declarado.
  const head = await storageReadHead(BUCKET, pending);
  if (!head.ok) return failWith(UPLOAD_FAILED, pending);
  if (head.data.length === 0) return failWith(UPLOAD_EMPTY, pending);
  if (!headMatchesMime(claims.mime, head.data)) return failWith(FAKE_FILE, pending);

  // 6. A la clave final. Si el move falla y otra confirmación ya movió, `failWith` lo resuelve como replay.
  const storageKey = finalKey(claims);
  const moved = await storageMove(BUCKET, pending, storageKey);
  if (!moved.ok) return failWith(UPLOAD_FAILED, pending);

  // 7. INSERT con el id del token (así el replay es una lectura por PK).
  try {
    await runWithRls(actor.tenantId, (tx) =>
      tx.patientFile.create({
        data: {
          id: claims.fileId,
          tenantId: actor.tenantId,
          patientId: claims.patientId,
          uploaderId: actor.userId ?? undefined,
          // BC2 (C-HCR2): autor = profesional de quien confirma; no se cambia nunca después (W0-REV-1).
          authorPractitionerId,
          name: claims.fileName,
          mime: claims.mime,
          sizeBytes: claims.sizeBytes,
          storageKey,
          category: claims.category,
          description,
        },
      }),
    );
  } catch (e) {
    // Si la fila existe (otra confirmación la escribió) la clave final es suya y NO se borra. Si no, el objeto ya
    // movido quedaría huérfano: PHI sin fila. Se borra y se reporta.
    if (await rowExists(actor.tenantId, claims)) return { ok: true, data: { id: claims.fileId, replayed: true } };
    await discardObject(storageKey);
    reportError("patient_file.confirm_insert_failed", e, { fileId: claims.fileId });
    return { ok: false, error: UPLOAD_FAILED };
  }

  revalidatePath(`/pacientes/${claims.patientId}`);
  return { ok: true, data: { id: claims.fileId, replayed: false } };
}

async function rowExists(tenantId: string, c: PatientFileUploadClaims): Promise<boolean> {
  const n = await runWithRls(tenantId, (tx) =>
    tx.patientFile.count({ where: { id: c.fileId, tenantId, patientId: c.patientId } }),
  );
  return n > 0;
}
