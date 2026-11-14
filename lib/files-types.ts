import type { PatientFileCategory } from "@prisma/client";

export type PatientFileRow = {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  category: PatientFileCategory;
  description: string | null;
  createdAt: Date;
  hasDownload: boolean;
  /**
   * BC2 (R-FILE, C-HCR2): quien lista puede borrarlo = es el autor o su custodio. Con un grant (atajo AUTHOR o «Compartida
   * con…») solo se lee. BC4: «borrar» ARCHIVA (`archivePatientFile`) y un archivo compartido se puede archivar
   * (D-ARC-5); sus grants quedan vivos e invisibles.
   */
  canDelete: boolean;
  /** BC2 (C-HCR2): autor clínico (Practitioner). Id de profesional, no dato del paciente. */
  authorPractitionerId: string | null;
  /** Nombre del autor para «Cargado por…» (`displayMemberName`); null si no se resolvió o ya no es miembro. */
  authorName: string | null;
  /** Lo cargó quien mira (autor = `scope.viewerPractitionerId`). */
  mine: boolean;
  /** Tiene algún grant FILE, vivo o revocado: ya no se borra en duro (D-HCR-7, FK RESTRICT). */
  shared: boolean;
};

/**
 * Subida firmada de archivos del paciente (T4 FC-4b, contrato C-FC10; brief §24.8). El tope viejo de 25 MB era
 * inalcanzable: el body de una server action en Vercel corta en 4,5 MB (`next.config.mjs`). Ahora el navegador sube
 * directo a Storage con una URL firmada (prefijo `pending/`) y el server confirma con un token HMAC.
 *
 * `{ mode: "stub" }`: sin Storage configurado (dev/CI) la UI cae al camino de siempre, como el resto de `lib/files.ts`.
 */
export const PATIENT_FILE_MAX_BYTES = 25 * 1024 * 1024; export const PATIENT_FILE_UPLOAD_TTL_S = 900;
export type PatientFileUploadTicket = { mode: "signed"; uploadUrl: string; confirmToken: string; expiresAt: string } | { mode: "stub" };
/**
 * Lo que firma el token de confirmación (`lib/patient-file-upload-token.ts`). La clave de Storage se deriva de estos
 * claims, nunca de algo que mande el cliente al confirmar.
 */
export type PatientFileUploadClaims = { tenantId: string; patientId: string; fileId: string; mime: string; sizeBytes: number; category: PatientFileCategory; fileName: string; userId: string; exp: number };
