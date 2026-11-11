/**
 * PP-ACC (W2, R1 del gate de PP): contrato del lado consultorio de los pedidos de vínculo (`PortalLinkRequest`, M27).
 * Puro (tipos, zod y copy): lo consumen `lib/patient-portal-requests.ts` ("use server", que solo exporta funciones
 * async) y el perfil del paciente del staff (STAFF, W3/W4).
 *
 * Cuándo existe un pedido: el paciente quiso reclamar una ficha desde el portal y el reclamo automático no se pudo
 * (ficha por DNI, email distinto, ficha con historia…: C-PP3). En vez de vincular solo, CLAIM-TRN deja el pedido y el
 * consultorio decide: «Vincular» (CAS con `linkPatientCas`) o «Descartar». Nunca se vincula sin la acción del
 * consultorio (R1).
 *
 * C-PP6: la fila del staff trae lo justo para decidir (email y nombre de la cuenta, y el turno de la prueba si lo hay).
 * No trae nada del perfil de la cuenta del paciente (`PatientUserProfile` es SERVICE_ONLY: el staff no lo lee).
 */
import { z } from "zod";

export const PORTAL_LINK_REQUEST_STATUSES = ["PENDING", "LINKED", "DISMISSED"] as const;
export type PortalLinkRequestStatus = (typeof PORTAL_LINK_REQUEST_STATUSES)[number];

/** Fila de «Pedidos de vínculo» del perfil del paciente (solo los PENDING de ESTA ficha). */
export type PortalLinkRequestRow = {
  id: string;
  /** ISO. */
  createdAt: string;
  /** La cuenta del portal que pide el vínculo (`UserProfile`: email verificado y nombre si lo cargó). */
  account: { email: string; fullName: string | null };
  /** El turno con el que intentó reclamar (rastro sin FK; se lee con `where: { id, tenantId }`). null = sin turno. */
  booking: { scheduledFor: string } | null;
  /**
   * Fixer de PP-W2 (M2): el email de la cuenta coincide con el de la ficha (normalizado, lo calcula el server en
   * `listPortalLinkRequests`). `false` también con la ficha sin email. La UI (STAFF, W4) lo marca «el email no coincide» y «Vincular» pide confirmarlo.
   */
  emailMatches: boolean;
};

const Id = z.string().trim().min(1).max(64);

export const ListPortalLinkRequestsInput = z.object({ patientId: Id }).strict();
export const ResolvePortalLinkRequestInput = z
  .object({
    id: Id,
    /** «Vincular» = LINK; «Descartar» = DISMISS (nunca se borra: D-PP-20). */
    decision: z.enum(["LINK", "DISMISS"]),
    /**
     * Fixer de PP-W2 (M2): «Vincular» con el email de la cuenta distinto del de la ficha (o la ficha sin email) exige
     * `true`: el staff confirmó que esa cuenta es del paciente. Sin esto vuelve `code: "needsMismatchConfirm"`.
     */
    confirmMismatch: z.boolean().optional(),
  })
  .strict();
export type ResolvePortalLinkRequestInputT = z.input<typeof ResolvePortalLinkRequestInput>;

export type ResolvePortalLinkRequestResult = { status: "LINKED" | "DISMISSED" };

/**
 * Rechazo tipado de «Vincular» sin confirmar emails distintos (M2). La UI pide la confirmación con `useConfirm` y
 * reenvía con `confirmMismatch: true`; el resto de los rechazos son `ActionResult` comunes (solo `error`).
 */
export type ResolvePortalLinkNeedsConfirm = { ok: false; error: string; code: "needsMismatchConfirm" };

/** Copy del staff (voseo). Ningún mensaje dice nada de otra ficha ni de otro consultorio. */
export const PORTAL_LINK_REQUEST_COPY = {
  invalid: "Datos inválidos.",
  notFound: "Pedido no encontrado.",
  patientNotFound: "Paciente no encontrado.",
  forbiddenView: "No tenés acceso a los pedidos de este paciente.",
  /** Vincular abre el portal de la ficha: como invitar al portal (`sendPatientPortalInvite`), pide acceso completo. */
  forbiddenLink: "Para vincular la cuenta necesitás acceso completo a este paciente.",
  forbiddenDismiss: "No tenés permiso para resolver los pedidos de este paciente.",
  stale: "Este pedido ya lo resolvió otra persona. Recargá la página.",
  archived: "La ficha está archivada: restaurala antes de vincular una cuenta.",
  alreadyLinked: "Esta ficha ya está vinculada a otra cuenta del portal. Descartá el pedido o hablalo con el paciente.",
  accountHasOther:
    "Esa cuenta ya está vinculada a otra ficha de este consultorio. Descartá el pedido o hablalo con el paciente.",
  accountNotPatient: "Esa cuenta no puede usar el portal de pacientes. Descartá el pedido.",
  conflict: "La ficha cambió mientras la vinculabas. Recargá la página y probá de nuevo.",
  needsMismatchConfirm:
    "El email de la cuenta no coincide con el de la ficha. Confirmá que la cuenta es de este paciente antes de vincularla.",
} as const;
