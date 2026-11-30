/**
 * Server-internal helpers for the public booking flow. Not "use server" —
 * these must NEVER be exposed as RPC endpoints, only invoked from server
 * components / server actions that have already validated the caller.
 *
 * Importantly, `findPatientByEmailForPrefill` returns PII and must only
 * be called from a context where the email has already been validated
 * against a verified Supabase session (`user.email_confirmed_at`).
 */
import "server-only";
// Cross-tenant prefill lookup, no single-tenant Actor → service channel (BYPASSRLS). See lib/db.ts#prismaService.
import { prismaService as prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { PUBLIC_HOLD_CAPACITY_MS, isHoldingCapacity, isPublicReservation } from "@/lib/booking-capacity";
import { lockCapacityWindow } from "@/lib/booking-cap-lock";
import { isPublicBookingOpen, type TenantEntitlements } from "@/lib/tenant-modules";
import { tenantAccessEnforcement, whatsappMode, type WhatsappMode } from "@/lib/env";
import { isWhatsAppActive, pickWaSender, whatsAppActiveFor } from "@/lib/whatsapp/active-internal";
import { getLiveAccountsCached } from "@/lib/whatsapp/account-internal";
import { phoneKey, toWhatsAppE164 } from "@/lib/phone";
import { logger } from "@/lib/logger";
import {
  TENANT_ACCESS_SELECT,
  effectiveMode,
  publicSurfacesOpen,
  tenantAccessFor,
  type TenantAccessInput,
} from "@/lib/tenant-access";
import { getVerifiedSessionUser } from "@/lib/session-user";
import { emailEqualsFilter, sameEmail } from "@/lib/email-match";
import { auditInTx } from "@/lib/audit";
import { normalizePassport } from "@/lib/passport";
import { patientMailRecipient } from "@/lib/booking-guest-mail";
import { linkPatientCasInTx, portalAccountEligibility } from "@/lib/portal-link-internal";
import { env } from "@/lib/env";
import { sendEmail } from "@/lib/email";
// Registra el sink de EmailLog (ver `lib/email/log.ts`: cada emisor lo importa junto con `sendEmail`).
import "@/lib/email/log";
import { buildPatientBookingMail, type PatientBookingMailEvent } from "@/lib/booking-patient-notify-internal";
import { loadEffectiveBookingPolicyInTx } from "@/lib/booking-policy-internal";
import { bookingPolicyNotice } from "@/lib/booking-policy-logic";
import { bookingManageLinkPath, signBookingIcsToken, signBookingManageToken } from "@/lib/booking-manage-token";
import { makePortalClaimMailToken } from "@/lib/portal-claim-token";
import { portalClaimEntry, portalSignIn } from "@/lib/portal-paths";
import { publicPractitionerName } from "@/lib/display-name";
import { isSiteSlugShape, siteLogoUrl } from "@/lib/clinic-site-logic";
import { RESERVED_SLUGS } from "@/lib/onboarding-logic";
import {
  normalizeDocumentId,
  normalizePhoneForCompare,
  type PrefillPatient,
  type PublicClinic,
} from "@/lib/public-booking-types";

// ──────────────────────────────────────────────────────────────────────
// WhatsApp del turnero (WA-S8, §26.5)
// ──────────────────────────────────────────────────────────────────────

/**
 * ¿Un turno de ESTE profesional sale avisado por WhatsApp? (condición para guardar el consentimiento del turnero.)
 * Regla común de `lib/whatsapp/active-internal.ts`, variante `notices` (ZF2): remitente activo Y al menos un aviso
 * automático prendido. Antes bastaba la cuenta ACTIVE y, con los dos avisos apagados, el turnero prometía «te avisamos
 * por WhatsApp» sin que fuera a salir nada (hallazgo de ZB).
 *
 * GA WA2 (W2b, WA2-CONS; C-WA2-1, D-WA2-1): por profesional. El remitente es el de `resolveWaSender`, la MISMA regla
 * que el hook usa al mandar: el número del consultorio vivo decide solo (con sus avisos apagados es false aunque el
 * profesional tenga los suyos prendidos: no hay segunda caída, `[GA-WA2-CONS5]`); si el consultorio no tiene número
 * vivo, el del profesional (`[GA-WA2-CONS4]`). Antes era «la cuenta del consultorio» y un profesional con su propio
 * número no podía recibir el consentimiento.
 *
 *   - Con `off` corta ANTES de leer la cuenta: 0 sentencias (regla de T6: el modo apagado no agrega queries).
 *   - Las cuentas salen de `getLiveAccountsCached`: en caliente 0 sentencias; el turnero es la superficie pública más
 *     visitada y no paga una lectura por request.
 *   - Si la lectura falla, false (no tira): el turnero sigue reservando sin la casilla. Sin PHI en el log.
 */
export async function turneroWhatsAppActive(tenantId: string, practitionerId: string, mode?: WhatsappMode): Promise<boolean> {
  return whatsAppActiveFor(tenantId, practitionerId, "notices", { mode, logEvent: "booking.public.whatsapp_account_failed" });
}

/** Lo que `getPublicClinic` expone de WhatsApp (contrato para el wizard, W3 TEL-U-PUB). */
export type TurneroWhatsAppFlags = {
  /** Algún profesional que el turnero ofrece sale avisado (= `PublicClinic.whatsappNotices`, el flag de siempre). */
  whatsappNotices: boolean;
  /** Clave = `practitionerId`, SOLO los que salen avisados (clave ausente = sin casilla para ese profesional). */
  whatsappNoticesByPractitioner: Record<string, true>;
  /** D-WA2-10: la casilla arranca tildada (con el texto a la vista) para los profesionales del mapa. */
  whatsappConsentDefault: boolean;
};

/**
 * Los flags de la casilla del turnero para todos los profesionales que ofrece, con UNA lectura de cuentas (la misma
 * que `turneroWhatsAppActive` haría por cada uno). `consentDefaultColumn` = `Tenant.waConsentDefault` de la lectura del
 * `Tenant` que `getPublicClinic` ya hace (columna de la misma sentencia: 0 sentencias nuevas, y siempre fresca: esa
 * lectura no se cachea). Con `off`, 0 sentencias; si la lectura falla, todo false y log sin PHI.
 */
export async function turneroWhatsAppFlags(
  tenantId: string,
  practitionerIds: readonly string[],
  consentDefaultColumn: boolean,
  mode: WhatsappMode = whatsappMode()
): Promise<TurneroWhatsAppFlags> {
  const none: TurneroWhatsAppFlags = { whatsappNotices: false, whatsappNoticesByPractitioner: {}, whatsappConsentDefault: false };
  if (mode === "off" || practitionerIds.length === 0) return none;
  try {
    const accounts = await getLiveAccountsCached(tenantId);
    const byPractitioner: Record<string, true> = {};
    for (const pid of practitionerIds) {
      if (isWhatsAppActive(pickWaSender(accounts, pid, mode)?.account ?? null, mode, "notices")) byPractitioner[pid] = true;
    }
    const any = Object.keys(byPractitioner).length > 0;
    return { whatsappNotices: any, whatsappNoticesByPractitioner: byPractitioner, whatsappConsentDefault: any && consentDefaultColumn };
  } catch (e) {
    logger.warn("booking.public.whatsapp_account_failed", { tenantId, err: e instanceof Error ? e.message : String(e) });
    return none;
  }
}

// ──────────────────────────────────────────────────────────────────────
// Switch del turnero (EV0, plan §15.3, EV-D2)
// ──────────────────────────────────────────────────────────────────────

/**
 * Columnas de `Tenant` que decide el switch (`TenantEntitlements`). Se suman al
 * `select` de cada lectura pública por slug para no hacer una query extra
 * (`getTenantModulesById` haría otra ida a la base por request del wizard).
 */
export const PUBLIC_BOOKING_SWITCH_SELECT = {
  vertical: true,
  // PL-1: sin `plan` — el turnero es un switch en todos los planes (C-PL1), y la columna legada
  // `Tenant.plan` ya no es el tipo de `TenantEntitlements.plan` (SaasPlan).
  publicBookingEnabled: true,
  // BO2-D: + las 4 columnas del acceso (C-BO1), en la misma lectura.
  ...TENANT_ACCESS_SELECT,
} as const;

/**
 * ¿Las superficies públicas SIN Actor de este consultorio están abiertas? (BO2-D, C-BO1 `publicSurfacesOpen`:
 * turnero, «Mis datos» del portal; el token realtime lo mira con el Actor). Con el modo EFECTIVO
 * (`TENANT_ACCESS_ENFORCEMENT`): con el default `banner` solo cierran suspendido y dado de baja (un trial vencido
 * sigue tomando turnos hasta que Martin pase a `enforce`); con `enforce`, también el solo lectura.
 * Lo que NUNCA se gatea acá: el webhook de MP (AUDIT §5.4: un pago siempre se concilia, aunque el consultorio
 * esté suspendido) y el estado de un turno ya reservado (`getPublicBookingStatus`, retorno de MP).
 */
export function publicSurfacesOpenFor(t: TenantAccessInput, now: Date = new Date()): boolean {
  return publicSurfacesOpen(effectiveMode(tenantAccessFor(t, now).mode, tenantAccessEnforcement()));
}

/** Turnero abierto = módulo prendido (switch EV0) Y superficies públicas abiertas (acceso BO2-D). */
export function isPublicTurneroOpen(
  t: Pick<TenantEntitlements, "publicBookingEnabled"> & TenantAccessInput,
  now: Date = new Date()
): boolean {
  return isPublicBookingOpen(t) && publicSurfacesOpenFor(t, now);
}

/** Contacto PÚBLICO del consultorio (lo que cargó en el onboarding para mostrar). */
export type PublicClinicContact = {
  name: string;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  /** PP-ZF3 (ZB-1): `Tenant.palette`, para que la página de «no disponibles» vaya con la paleta del consultorio. */
  palette?: string | null;
};

export type PublicBookingGate =
  | { state: "open" }
  | { state: "closed"; contact: PublicClinicContact }
  /** BO2-D (BO-D9): el slug pedido es un alias viejo; `slug` es el vigente (la página redirige). */
  | { state: "moved"; slug: string };

/**
 * ¿Qué muestra `/c/[slug]/booking`? null = el slug no existe (404, como antes);
 * closed = el consultorio existe pero no toma turnos online → página "Turnos
 * online no disponibles" con su contacto público. Cerrado ≠ 404 a propósito:
 * el link del turnero ya circuló (Instagram, WhatsApp) y un 404 parece un link
 * roto; el contacto le da al paciente por dónde pedir el turno.
 *
 * Solo devuelve campos que el consultorio publicó (`phone`, `whatsapp`,
 * `publicEmail`); nunca profesionales, servicios ni nada de pacientes.
 */
export async function getPublicBookingGate(slug: string): Promise<PublicBookingGate | null> {
  const read = await readPublicBookingGate(slug);
  return read ? read.gate : null;
}

/**
 * `getPublicBookingGate` + el id del tenant, para uso interno del loader (el
 * prefill se acota a este consultorio, EV0 V.Z P2). El id no viaja en
 * `PublicBookingGate` ni en `PublicClinic`: no tiene por qué llegar al cliente.
 */
async function readPublicBookingGate(
  slug: string
): Promise<{ tenantId: string; gate: PublicBookingGate } | null> {
  const t = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, name: true, phone: true, whatsapp: true, publicEmail: true, palette: true, ...PUBLIC_BOOKING_SWITCH_SELECT },
  });
  if (!t) {
    // BO2-D (BO-D9): ¿es un slug viejo? El slug VIVO gana siempre (se miró primero): si un alias quedara pisado
    // por un alta nueva con ese slug, el link va al consultorio que hoy lo tiene, nunca a otro por un alias.
    const moved = await resolveSlugAlias(slug);
    return moved ? { tenantId: moved.tenantId, gate: { state: "moved", slug: moved.slug } } : null;
  }
  // Abierto = switch + acceso (BO2-D). Un consultorio suspendido o dado de baja muestra la misma página
  // «Turnos online no disponibles» (molde EV0) con su contacto público: el link ya circuló y un 404 parece roto.
  if (isPublicTurneroOpen(t)) return { tenantId: t.id, gate: { state: "open" } };
  return {
    tenantId: t.id,
    gate: {
      state: "closed",
      contact: { name: t.name, phone: t.phone, whatsapp: t.whatsapp, email: t.publicEmail, palette: t.palette },
    },
  };
}

/**
 * Slug viejo → slug vigente del consultorio (BO2-D, BO-D9). `TenantSlugAlias` es SERVICE_ONLY: se lee por el
 * canal service (este módulo ya lo usa). null = no es un alias. Exportado para que otras superficies públicas por
 * slug (portal) puedan redirigir con la misma regla.
 */
export async function resolveSlugAlias(slug: string): Promise<{ tenantId: string; slug: string } | null> {
  const alias = await prisma.tenantSlugAlias.findUnique({
    where: { slug },
    select: { tenant: { select: { id: true, slug: true } } },
  });
  return alias ? { tenantId: alias.tenant.id, slug: alias.tenant.slug } : null;
}

export type PublicBookingPageData =
  | { state: "closed"; contact: PublicClinicContact }
  | { state: "moved"; slug: string }
  | {
      state: "open";
      clinic: PublicClinic;
      /**
       * PP (C-PP3, D-PP-10; para UI-TRN-BR): `canBookForSelf` = la sesión es una cuenta de paciente usable (verificada,
       * sin Membership, no superadmin ni deshabilitada): el wizard ofrece «Para mí / Para otra persona». `linked` = ya
       * tiene ficha viva en este consultorio («Para mí» con la identidad bloqueada; el prefill es esa ficha).
       */
      session: { email: string; fullName: string | null; canBookForSelf?: boolean; linked?: boolean } | null;
      prefill: PrefillPatient | null;
    };

/**
 * Loader de `app/(booking)/c/[slug]/booking/page.tsx` (testeable sin render).
 * Con el turnero cerrado corta ANTES de leer la sesión de Supabase y del
 * prefill: `findPatientByEmailForPrefill` devuelve PII (DNI, nacimiento,
 * cobertura) y una página que no va a mostrar el wizard no tiene por qué
 * cargarla. null → `notFound()` en la página.
 */
export async function loadPublicBookingPage(slug: string): Promise<PublicBookingPageData | null> {
  const read = await readPublicBookingGate(slug);
  if (!read) return null;
  const { gate, tenantId } = read;
  if (gate.state === "closed") return { state: "closed", contact: gate.contact };
  // Alias: antes de la sesión y del prefill (la página redirige; no hay nada que cargar).
  if (gate.state === "moved") return { state: "moved", slug: gate.slug };

  // Re-chequea el switch adentro: si lo apagaron entre las dos lecturas, null
  // (404 de un request) es aceptable; mostrar el wizard con datos, no.
  // CF4 PUB (M6): `getPublicClinic` se mudó a `public-booking-read-internal.ts`, que importa de ESTE archivo el
  // switch del turnero, la nota de particular y el aviso de WhatsApp. Un import estático cerraría el ciclo
  // internal ↔ read-internal (antes era internal ↔ el "use server"); con el import dinámico, recién al llamar, el grafo
  // estático queda acíclico y el orden de evaluación de los módulos deja de importar.
  const { getPublicClinic } = await import("@/lib/public-booking-read-internal");
  const clinic = await getPublicClinic(slug);
  if (!clinic) return null;

  // Prefill is only attempted when the user has a verified Supabase
  // session — the `findPatientByEmailForPrefill` helper trusts the email
  // it receives, so we must prove it belongs to the requester first.
  let prefill: PrefillPatient | null = null;
  let session: { email: string; fullName: string | null; canBookForSelf?: boolean; linked?: boolean } | null = null;
  try {
    // IAM-3a: un solo `auth.getUser()` por request (`getVerifiedSessionUser`, nunca tira).
    const user = await getVerifiedSessionUser();
    if (user?.email && user.emailConfirmedAt) {
      session = {
        email: user.email,
        fullName: user.fullName,
      };
      // EV0 V.Z (P2, PD-14): SOLO fichas de ESTE consultorio. Antes se buscaba
      // por email en todos (canal de servicio, BYPASSRLS): un paciente de A que
      // abría el turnero de B veía precargados DNI, nacimiento, cobertura y
      // contacto de emergencia que cargó A — y B, al reservar, los recibía.
      // Entre consultorios solo viaja el nombre de la sesión (`fullName`).
      prefill = await findPatientByEmailForPrefill(user.email, {
        tenantId,
        userId: user.id,
      });
      // PP (C-PP3): misma regla que el submit («Para mí» la vuelve a mirar al escribir; esto es solo para pintar).
      const eligible =
        (await portalAccountEligibility({ id: user.id, email: user.email, emailVerified: true })) === "ok";
      const linked = eligible
        ? !!(await prisma.patient.findFirst({ where: { tenantId, userId: user.id, archivedAt: null }, select: { id: true } }))
        : false;
      session = { ...session, canBookForSelf: eligible, linked };
    }
  } catch {
    /* Supabase not configured — anonymous flow is the default */
  }
  return { state: "open", clinic, session, prefill };
}

/**
 * Ficha de ESTE consultorio para precargar el wizard. El caller prueba que el
 * email (y el `userId`) son del que pide: sesión de Supabase verificada.
 *
 * EV0 V.Z (P2): `tenantId` es obligatorio. Antes era opcional y el único caller
 * no lo pasaba → `findFirst` por email en TODOS los consultorios. Criterio
 * determinístico dentro del consultorio:
 *   1. la ficha vinculada al usuario (`Patient.userId`, único por consultorio):
 *      el vínculo prueba identidad, gana aunque el email de la ficha sea otro;
 *   2. si no, la ficha con ese email, solo si es UNA (sin mayúsculas): dos
 *      fichas (p. ej. familiares que comparten casilla) son ambiguas → sin
 *      prefill, antes que mostrar los datos de la persona equivocada. Desde M30
 *      (BC1, C-IMP8) el email ni siquiera es único por consultorio (familias,
 *      import de drapp): el `take: 2` es lo que decide `ambiguous` ([IMP-UNQ4]).
 *
 * IAM-0a: el email iba pelado a un `ILIKE` (`equals` + `mode: "insensitive"`):
 * `jpere_@hotmail.com` verificado recibía precargados DNI, nacimiento y
 * cobertura de `jperez@hotmail.com`. Filtro escapado + `sameEmail`.
 */
export async function findPatientByEmailForPrefill(
  email: string,
  opts: { tenantId: string; userId?: string | null }
): Promise<PrefillPatient | null> {
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || !opts.tenantId) return null;
  const include = {
    coverages: { orderBy: { id: "desc" } },
    emergency: { orderBy: { id: "asc" } },
  } satisfies Prisma.PatientInclude;
  let row = opts.userId
    ? await prisma.patient.findFirst({
        where: { tenantId: opts.tenantId, userId: opts.userId },
        include,
      })
    : null;
  if (!row) {
    const byEmail = await prisma.patient.findMany({
      where: { tenantId: opts.tenantId, email: emailEqualsFilter(trimmed) },
      include,
      orderBy: { id: "asc" },
      take: 2,
    });
    // Post-filtro exacto (defensa en profundidad): devuelve PHI.
    const exact = byEmail.filter((p) => sameEmail(p.email, trimmed));
    if (exact.length !== 1 || byEmail.length !== 1) return null;
    row = exact[0];
  }
  return {
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email ?? trimmed,
    phone: row.phone ?? "",
    documentId: row.documentId ?? "",
    dateOfBirth: row.dateOfBirth ? row.dateOfBirth.toISOString().slice(0, 10) : "",
    coverageInsurer: row.coverages[0]?.insurer ?? "",
    coveragePlan: row.coverages[0]?.planName ?? "",
    emergencyName: row.emergency[0]?.name ?? "",
    emergencyPhone: row.emergency[0]?.phone ?? "",
    notes: "",
    passport: row.passport ?? "",
  };
}

// ──────────────────────────────────────────────────────────────────────
// Resolución de la ficha en la reserva pública (H4, A2b-S-pub)
// ──────────────────────────────────────────────────────────────────────

/** Nota que ve el kine en el turno cuando el contacto tipeado no es el de la ficha. */
export const PUBLIC_CONTACT_MISMATCH_NOTE =
  "Reserva online · datos de contacto distintos a la ficha";
/**
 * T5 (TP-D22): el cobro online del turnero se calculó como PARTICULAR porque el contacto tipeado no es el de la ficha
 * (no se usa la obra social de una ficha ajena: revelaría su copago). Va a la nota del turno para que la recepción
 * sepa por qué el monto cobrado no es el copago de siempre; `getPublicBookingStatus` la usa para repetir la cuenta.
 */
export const PUBLIC_PARTICULAR_CHARGE_NOTE =
  "Reserva online · el pago online se calculó como particular (datos de contacto distintos a la ficha)";
/**
 * BC1 (D-IMP-2): el DNI de la reserva coincidía con una ficha archivada por «Deshacer importación» y la reserva la
 * reactivó. Va a la nota del turno para que el consultorio sepa por qué reapareció en Pacientes.
 *
 * (La nota `PUBLIC_SHARED_CONTACT_NOTE` «email o teléfono ya usado por otra ficha» se fue con M30: el contacto
 * repetido ahora se guarda en la ficha nueva, C-IMP8.)
 */
export const PUBLIC_IMPORT_REACTIVATED_NOTE =
  "Reserva online · la ficha estaba archivada por «Import deshecho» y se reactivó";

export type PublicPatientInput = {
  firstName: string;
  lastName: string;
  /** Ya normalizado (trim + minúsculas) por el schema. PP (CLAIM-TRN): null = no lo dio (teléfono O email). */
  email: string | null;
  /** PP (CLAIM-TRN): null = no lo dio. */
  phone: string | null;
  documentId: string;
  /** CF-FORM (§28): opcional en el turnero; null = no la dio (`Patient.dateOfBirth` es nullable). */
  dateOfBirth: Date | null;
  coverageInsurer?: string;
  coveragePlan?: string;
  emergencyName?: string;
  emergencyPhone?: string;
  /**
   * HF-TRN (M42e): ya normalizado por el schema (`normalizePassport`: recortado y en mayúsculas). null = no lo dio. Solo
   * se escribe en una ficha NUEVA; con una ficha existente va a la nota (criterio H4, como la obra social).
   */
  passport?: string | null;
};

export type PublicPatientResolution = {
  patientId: string;
  created: boolean;
  /**
   * Contacto tipeado que NO quedó en la ficha: va al snapshot
   * `guestName/guestEmail/guestPhone` del turno para que el kine lo revise.
   */
  contactSnapshot: { guestName: string; guestEmail: string | null; guestPhone: string | null } | null;
  /** Líneas para la nota del turno (revisión del kine). */
  reviewNotes: string[];
  /**
   * T5 (TP-D22): el DNI matcheó una ficha EXISTENTE y el contacto o el nombre tipeados no son los de la ficha. El
   * cobro online se calcula como particular. Una ficha nueva sin email/teléfono (familia que comparte) NO cuenta: su
   * cobertura es la que tipeó quien reserva.
   */
  contactMismatch: boolean;
  /**
   * PP (C-PP3, CLAIM-TRN): la ficha la creó ESTE flujo del turnero y se puede dejar la prueba de reclamo (`ks_claim` y el
   * token del mail). true si `created`, o si el DNI matcheó una ficha que es el reintento de un alta online que perdió
   * el horario (pp-design: `resolvePublicPatient` crea la ficha ANTES de la tx del turno): `selfCreatedAt`, sin
   * vínculo, no archivada, SIN ningún turno y con el contacto y el nombre tipeados iguales. Cualquier otra ficha que
   * matcheó por DNI → false (nunca se reclama: solo PD-15 o invitación).
   */
  claimable: boolean;
  /** PP (C-PP3, «Para mí»): la ficha NUEVA quedó vinculada a la cuenta (`linkUserId`) en la tx que la creó. */
  linked: boolean;
};

/**
 * `Patient.archivedReason` de «Deshacer importación» (M30, `Patient_archivedReason_check`; el único valor hasta BC4
 * Archivados). El literal vive en el CHECK de la base; los demás lectores (`lib/patient-import/{classify,undo-logic}.ts`)
 * lo comparan igual, a mano.
 */
const IMPORT_UNDO_REASON = "import_undo";

function isP2002(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/**
 * GA WA2 (W2b, WA2-CONS; diseño §A «Adopción»): mismo teléfono = misma `phoneKey` (`lib/phone.ts`), que ignora el 9
 * del celular, el 0 y el 15: la ficha con `+54 9 11 2345-6789` (E.164 desde TEL) y el `011 15 2345-6789` tipeado en el
 * turnero son el mismo número (`[GA-WA2-CONS6]`). Antes se comparaban los dígitos crudos y cada paciente conocido que
 * tipeaba su celular «a la argentina» caía en «datos de contacto distintos» (nota de revisión y, con cobro online, el
 * cobro como particular de TP-D22). Si alguno de los dos no da clave (menos de 8 dígitos), dígitos crudos como antes.
 */
function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = phoneKey(a);
  const kb = phoneKey(b);
  if (ka !== null && kb !== null) return ka === kb;
  return normalizePhoneForCompare(a) === normalizePhoneForCompare(b);
}

const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Encuentra o crea la ficha de quien reserva online. Reglas (H4):
 *
 *   - **Match SOLO por DNI normalizado** (ya no por email): antes un
 *     `OR [email, documentId]` hacía que alguien que tipeara el email de un
 *     familiar reservara a nombre de la ficha del familiar.
 *   - **Nunca se parchea una ficha existente** (ni email, ni teléfono, ni
 *     "solo si estaba vacío"). Antes se completaban los campos nulos: un
 *     anónimo con el DNI de otro dejaba SU email en esa ficha y, al loguearse
 *     con Google, `/portal` y el prefill le mostraban la HC ajena (takeover).
 *     Si el contacto tipeado difiere, va al snapshot del turno + nota.
 *     Obra social y contacto de emergencia de una ficha existente tampoco se
 *     escriben (la cobertura cambia el copago): van a la nota.
 *   - **Ficha nueva con email/teléfono de otra ficha** (familia que comparte
 *     celular o mail): se crea CON ese contacto (BC1, C-IMP8: M30 sacó los
 *     únicos `(tenantId, email|phone)`). Hasta M30 se creaba sin el campo que
 *     chocaba y el contacto iba al snapshot del turno con una nota «¿familiar?»;
 *     el email repetido no abre la ficha ajena: el auto-vínculo del portal y el
 *     prefill exigen UNA ficha con ese email (`ambiguous`, PD-15).
 *   - **DNI de un «Import deshecho»** (BC1, D-IMP-2): la ficha archivada con
 *     `archivedReason = 'import_undo'` se REACTIVA y el turno va a ella (con la
 *     nota `PUBLIC_IMPORT_REACTIVATED_NOTE` y `patient.import.reactivate` en el
 *     audit). Crear otra no era opción: el único crudo `(tenantId, documentId)`
 *     incluye archivados (D-IMP-5) y el alta chocaba. Un archivado A MANO no se
 *     reactiva (lo decidió el consultorio): como siempre, el turno va a esa ficha.
 *   - Un P2002 por carrera (dos submits con el mismo DNI a la vez, o una
 *     reactivación que choca con una ficha viva recién creada con ese DNI) se
 *     reintenta desde cero: la segunda vuelta ve la fila que ganó.
 *
 * Corre en el canal de servicio (sin Actor): el `tenantId` lo resolvió el
 * caller por slug y todas las queries lo filtran a mano.
 */
export async function resolvePublicPatient(
  tenantId: string,
  input: PublicPatientInput,
  opts: {
    practitionerId: string;
    /**
     * PP (C-PP3, «Para mí» con sesión): si la ficha se CREA acá, se vincula a esta cuenta por CAS
     * (`linkPatientCasInTx`) en la MISMA tx del alta. Una ficha que matcheó por DNI nunca se vincula (solo PD-15). El
     * caller ya comprobó que la cuenta es elegible y que no tiene una ficha viva en el consultorio.
     */
    linkUserId?: string | null;
  }
): Promise<PublicPatientResolution> {
  const dni = normalizeDocumentId(input.documentId);
  const fullName = `${input.firstName} ${input.lastName}`.trim();
  const snapshot = { guestName: fullName, guestEmail: input.email, guestPhone: input.phone };

  for (let attempt = 0; ; attempt++) {
    try {
      // DNI normalizado: una ficha cargada a mano como "30.123.456" matchea "30123456". BC1 (C-IMP1): con
      // `patient_dni_norm` (M30), la MISMA expresión del único `Patient_tenantId_documentIdNorm_key`, en vez de una
      // copia a mano del regexp (si alguna vez cambia la normalización, cambia en un solo lugar). Además
      // `patient_dni_norm` da NULL para un DNI vacío: el `coalesce(…, '')` de antes igualaba '' con toda ficha SIN DNI
      // (el zod exige 4 caracteres, así que no se alcanzaba, pero dependía de eso). Incluye archivados, como siempre:
      // primero las vivas, después la más vieja (D-IMP-2 abajo).
      const hits = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Patient"
        WHERE "tenantId" = ${tenantId}
          AND patient_dni_norm("documentId") = ${dni}
        ORDER BY ("archivedAt" IS NOT NULL), "createdAt" ASC
        LIMIT 1`;

      if (hits.length > 0) {
        let p = await prisma.patient.findFirstOrThrow({
          where: { id: hits[0].id, tenantId },
          include: { coverages: true, emergency: true },
        });
        const reviewNotes: string[] = [];
        if (p.archivedAt !== null && p.archivedReason === IMPORT_UNDO_REASON) {
          // D-IMP-2: reactivar el «Import deshecho». CAS sobre el motivo (si otro submit o el consultorio lo
          // restauró en el medio, count 0 y se sigue con la fila como está). `archivedReason` lo limpia también el
          // trigger `Patient_import_guard` al poner `archivedAt` en NULL; se escribe igual para no depender de eso.
          // No toca el origen (`importBatchId`, `external*`) ni la marca de auto-asignación: si quedó en «Consultorio
          // común», el primer turno la asigna (trigger de M30). Audit en la MISMA tx (existe si y solo si reactivó).
          // Un P2002 acá = una ficha VIVA con el mismo DNI normalizado apareció entre la lectura y el UPDATE: el
          // `continue` de abajo reintenta y la próxima vuelta la elige (las vivas van primero).
          const reactivated = await prisma.$transaction(async (tx) => {
            const res = await tx.patient.updateMany({
              where: { id: p.id, tenantId, archivedAt: { not: null }, archivedReason: IMPORT_UNDO_REASON },
              data: { archivedAt: null, archivedReason: null },
            });
            if (res.count !== 1) return false;
            await auditInTx(tx, {
              tenantId,
              action: "patient.import.reactivate",
              entity: "Patient",
              entityId: p.id,
              payload: { via: "turnero" },
            });
            return true;
          });
          if (reactivated) {
            reviewNotes.push(PUBLIC_IMPORT_REACTIVATED_NOTE);
            p = { ...p, archivedAt: null, archivedReason: null };
          }
        }
        // PP (CLAIM-TRN): teléfono O email. Se compara solo lo que se tipeó: quien vuelve y deja solo el celular (el
        // mismo de su ficha) no es «contacto distinto» por no repetir el email (si no, la nota y el cobro como
        // particular de TP-D22 le caían a todo paciente conocido que no completara los dos).
        const contactDiffers =
          (input.email !== null && !sameText(p.email, input.email)) ||
          (input.phone !== null && !samePhone(p.phone, input.phone)) ||
          !sameText(p.firstName, input.firstName) ||
          !sameText(p.lastName, input.lastName);
        if (contactDiffers) reviewNotes.push(PUBLIC_CONTACT_MISMATCH_NOTE);
        if (input.coverageInsurer) {
          const declared = [input.coverageInsurer, input.coveragePlan].filter(Boolean).join(" · ");
          const onFile = p.coverages.some((c) => sameText(c.insurer, input.coverageInsurer));
          if (!onFile) reviewNotes.push(`Obra social declarada online: ${declared}`);
        }
        if (input.emergencyName && input.emergencyPhone) {
          const onFile = p.emergency.some((e) => samePhone(e.phone, input.emergencyPhone));
          if (!onFile) {
            reviewNotes.push(`Contacto de emergencia declarado online: ${input.emergencyName} · ${input.emergencyPhone}`);
          }
        }
        // HF-TRN (M42e): el pasaporte tampoco se escribe en una ficha existente (H4: quien reserva con un DNI ajeno no
        // completa ni pisa datos de identidad de esa ficha). Si no es el de la ficha —o la ficha no tiene—, va a la nota
        // para que el consultorio lo cargue si corresponde. Comparación sobre la forma normalizada de los dos lados (una
        // ficha cargada a mano antes de M42e podría estar en minúsculas).
        if (input.passport && normalizePassport(p.passport) !== input.passport) {
          reviewNotes.push(`Pasaporte declarado online: ${input.passport}`);
        }
        // PP (C-PP3): ¿es el reintento del alta online que perdió el horario? Solo entonces la ficha existente sigue
        // siendo «de este flujo» (ver `claimable`). La lectura de turnos solo corre si lo demás ya se cumple.
        const claimable =
          p.selfCreatedAt !== null &&
          p.userId === null &&
          p.archivedAt === null &&
          !contactDiffers &&
          (await prisma.booking.count({ where: { tenantId, patientId: p.id } })) === 0;
        return {
          patientId: p.id,
          created: false,
          contactSnapshot: contactDiffers ? snapshot : null,
          reviewNotes,
          contactMismatch: contactDiffers,
          claimable,
          linked: false,
        };
      }

      // Ficha nueva. BC1 (C-IMP8): con el email/teléfono tal cual, aunque otra ficha del consultorio ya los use
      // (familia). Hasta M30 se buscaba el «dueño» del contacto y la ficha nueva quedaba sin él ([IMP-UNQ1]).
      const created = await prisma.$transaction(async (tx) => {
        const p = await tx.patient.create({
          data: {
            tenantId,
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            phone: input.phone,
            // BC1 (REV-W2-2): el DNI se guarda NORMALIZADO, igual que el alta manual (`normalizePatientDocumentId`) y el
            // import: antes quedaba crudo («30.123.456») y convivían dos formatos (el único normalizado ya lo cubría).
            documentId: dni,
            dateOfBirth: input.dateOfBirth,
            // HF-TRN (M42e): opcional; ya normalizado y validado contra la regla del CHECK por el schema.
            passport: input.passport ?? null,
            // Dueño = el profesional elegido. Sin esto la ficha quedaba sin
            // dueño y, con la regla "acceso básico = solo ver" (A2), el propio
            // kine del turno no podía confirmarlo ni cobrarlo.
            assignedPractitionerId: opts.practitionerId,
            // PP (M27, C-PP3): ficha creada online. Es la marca que vuelve reclamable la ficha (con la prueba del
            // turnero) y el chip «Creado online» del perfil. Solo la escribe esta alta; nunca un backfill.
            selfCreatedAt: new Date(),
          },
          select: { id: true },
        });
        if (input.coverageInsurer) {
          await tx.coverage.create({
            data: {
              patientId: p.id,
              insurer: input.coverageInsurer.trim().replace(/\s+/g, " "),
              planName: input.coveragePlan || null,
            },
          });
        }
        if (input.emergencyName && input.emergencyPhone) {
          await tx.emergencyContact.create({
            data: { patientId: p.id, name: input.emergencyName, phone: input.emergencyPhone },
          });
        }
        // PP (C-PP3, «Para mí»): la ficha nueva se vincula a la cuenta en ESTA tx (CAS, count 1): si el vínculo no
        // entra, tampoco la ficha. `conflict` no puede darse con una fila recién creada. El caller ya descartó que la
        // cuenta tenga una ficha viva acá (la usaría); un P2002 de `Patient_tenantId_userId_key` solo sale de una carrera
        // (dos «Para mí» de la misma cuenta a la vez) y, tras los reintentos de abajo, termina en el error genérico.
        const linked = opts.linkUserId
          ? (await linkPatientCasInTx(tx, { userId: opts.linkUserId, tenantId, patientId: p.id })) === "linked"
          : false;
        return { id: p.id, linked };
      });

      return {
        patientId: created.id,
        created: true,
        contactSnapshot: null,
        reviewNotes: [],
        contactMismatch: false,
        claimable: !opts.linkUserId,
        linked: created.linked,
      };
    } catch (e) {
      // Carrera con otro submit (mismo DNI) o reactivación que choca con una
      // ficha viva del mismo DNI: la vuelta siguiente ve la fila ganadora.
      if (isP2002(e) && attempt < 2) continue;
      throw e;
    }
  }
}

/**
 * El mismo paciente vuelve a reservar online el horario de SU reserva pública
 * vencida (revisión A2): abandonó Mercado Pago, volvió a los 40 min y el wizard
 * le ofrece el slot, porque la reserva vencida ya no retiene cupo. Pero la fila
 * PENDING/UNPAID vieja sigue ocupando el índice único parcial
 * `(tenantId, patientId, scheduledFor)` y el create chocaba (P2002) → "Ya tenés
 * un turno reservado en ese horario." sin salida (la key del wizard es nueva).
 *
 * Decisión: la vieja pasa a CANCELLED y el caller crea la nueva en la MISMA tx
 * (si el create falla, se deshace también la cancelación). Descartado:
 *   - reusar la fila vieja: puede ser de otro servicio/profesional (el índice
 *     es solo paciente + instante) y "renovar" la retención exigía pisar
 *     `createdAt`, que es el alta real del turno;
 *   - resolverlo en el catch del P2002: la tx ya quedó abortada.
 * Un pago tardío sobre la preferencia vieja llega al turno CANCELLED y el
 * webhook NO lo reactiva: registra el pago y avisa "Pago de un turno cancelado
 * · revisá el reembolso" (contrato de A2b-S-pub). Es el mismo camino que el de
 * cualquier reserva cancelada, auditable, y nunca deja dos turnos vivos.
 *
 * Solo toca una fila que (a) es de este tenant y paciente en ese instante, (b)
 * es reserva pública (`isPublicReservation`, por la key) y (c) ya no retiene
 * cupo. El `updateMany` repite las condiciones + `updatedAt`: si un webhook la
 * pagó en el medio, no la cancela (count 0) y el create choca como antes.
 * Devuelve la fila cancelada, o null si no había nada que liberar.
 *
 * SV06a: devuelve `{id, practitionerId, scheduledFor, roomId}` (antes solo el
 * id) porque esa cancelación también es un cambio de turno que la Sala de
 * Espera realtime tiene que ver: el caller la manda como segundo ref de
 * `afterBookingsCommitted`, en la MISMA llamada que el alta nueva (un commit =
 * un publish). Se lee en el mismo `findFirst`: 0 statements nuevos.
 */
// CF4 ZF1 (ZA-1): la implementación se mudó a `lib/booking-lapsed-hold-internal.ts` para que el alta del staff, el
// lote y el motor de planes liberen la reserva vencida con el MISMO código (sin arrastrar este módulo del turnero). El
// contrato de arriba sigue valiendo tal cual; el `updateMany` ahora además repite el corte de 25 min y la key `pub:`.
export { releaseOwnExpiredPublicHold } from "@/lib/booking-lapsed-hold-internal";

// ──────────────────────────────────────────────────────────────────────
// Reserva sin cobro online (TP-0, H-TP0, plan §22.5)
// ──────────────────────────────────────────────────────────────────────

/**
 * Cobro TURNERO que impide promover un PENDING (C-TP8): ACTIVE (REQUIRED esperando el pago: promoverlo regalaría el
 * turno sin cobrar), AUTHORIZED (MP retiene el pago) o PAID (el webhook lo confirma en su tx). EXPIRED/CANCELLED/
 * REFUNDED no retienen nada.
 */
const LIVE_TURNERO_CHARGE = {
  origin: "TURNERO",
  status: { in: ["ACTIVE", "AUTHORIZED", "PAID"] },
} satisfies Prisma.OnlineChargeWhereInput;

export type PublicHoldPromotion =
  /** Esta llamada la pasó a CONFIRMED (count 1): el caller avisa (realtime + campana), una sola vez. */
  | { kind: "promoted"; ref: { id: string; practitionerId: string; scheduledFor: Date; roomId: string | null } }
  /** Ya no estaba PENDING (otro submit la promovió, el webhook la pagó, la confirmó la recepción): no se escribe. */
  | { kind: "already-confirmed" }
  | { kind: "cancelled" }
  /** Pasó el plazo del cupo (`isHoldingCapacity`, CF4: 25 min): el cupo ya se pudo dar a otro. No se escribe. */
  | { kind: "expired" }
  /** Hay un pago en curso (AUTHORIZED: efectivo, revisión): lo resuelve el webhook, no esta reserva. */
  | { kind: "payment-in-flight" }
  /** No existe, es de otro tenant o no es una reserva pública (key `pub:`): no se toca. */
  | { kind: "not-public" };

/**
 * Promueve UNA VEZ un hold público PENDING vigente a CONFIRMED/UNPAID (reservado, se paga en el consultorio).
 *
 * Dos caminos lo usan (`submitPublicBooking`):
 *   - replay con la misma key de un PENDING que nació con el checkout prendido (o anterior a TP-0) y ahora no hay
 *     checkout: el paciente reintentó porque MP fallaba (H-TP0) y su turno no puede seguir venciendo;
 *   - la preferencia falla (`checkout_degraded`): el consultorio nunca eligió el pago obligatorio, así que no se le
 *     traba la reserva al paciente por una caída de MP.
 *
 * Condiciones (las mismas del `updateMany`, que las repite para no pisar una carrera): de este tenant, key pública
 * (`isPublicReservation`: nunca un PENDING de la agenda), PENDING, UNPAID|FAILED, sin `Payment` AUTHORIZED, sin cobro TURNERO vivo (T5: `LIVE_TURNERO_CHARGE`) y DENTRO del
 * plazo del cupo (`createdAt >= now - PUBLIC_HOLD_CAPACITY_MS`, el complemento exacto de `publicHoldExpired`). Un
 * FAILED promovido pasa a UNPAID: el turno ya no espera pago online, se cobra en el consultorio; la fila `Payment`
 * FAILED queda como historia.
 *
 * Lock: el de cupo de (profesional, servicio, ventana), la MISMA clave que el create público y la agenda, ANTES del
 * `updateMany` y con `now` tomado después del lock. Sin él, un hold que vence entre el chequeo y el commit podía
 * quedar CONFIRMED mientras otro submit ya había tomado el cupo que veía libre (dos turnos en un cupo 1). Con él,
 * quien entró antes ya escribió (y para nosotros el hold también venció: `now` es posterior) y quien entra después ve
 * el CONFIRMED.
 *
 * Con count 0 (otro escritor en el medio) se relee y se clasifica SIN escribir: el aviso sale solo del que ganó.
 */
export async function promoteHeldPublicBookingInTx(
  tx: Prisma.TransactionClient,
  o: { tenantId: string; bookingId: string }
): Promise<PublicHoldPromotion> {
  const select = {
    id: true,
    tenantId: true,
    status: true,
    paymentStatus: true,
    createdAt: true,
    updatedAt: true,
    patientId: true,
    idempotencyKey: true,
    practitionerId: true,
    serviceId: true,
    scheduledFor: true,
    durationMin: true,
    roomId: true,
    payment: { select: { status: true } },
    // T5 (C-TP8): un cobro TURNERO vivo o pagado = el turno espera (o ya tiene) un pago de MP: no se promueve.
    onlineCharges: { where: LIVE_TURNERO_CHARGE, select: { id: true }, take: 1 },
  } satisfies Prisma.BookingSelect;
  type Row = Prisma.BookingGetPayload<{ select: typeof select }>;
  const read = () => tx.booking.findFirst({ where: { id: o.bookingId, tenantId: o.tenantId }, select });

  const classify = (b: Row | null, now: Date): PublicHoldPromotion | null => {
    // Solo la key actual `pub:<tenant>:<uuid>` (la que puede llegar acá: el replay busca por ella); una legada no se
    // promueve.
    if (!b || !b.idempotencyKey.startsWith("pub:") || !isPublicReservation(b)) return { kind: "not-public" };
    if (b.status === "CANCELLED") return { kind: "cancelled" };
    if (b.status !== "PENDING") return { kind: "already-confirmed" };
    if (b.paymentStatus === "AUTHORIZED" || b.payment?.status === "AUTHORIZED") return { kind: "payment-in-flight" };
    if (b.onlineCharges.length > 0) return { kind: "payment-in-flight" };
    // PAID/REFUNDED sobre un PENDING no lo deja el webhook (pasa a CONFIRMED): ante la duda, no se toca.
    if (b.paymentStatus !== "UNPAID" && b.paymentStatus !== "FAILED") return { kind: "payment-in-flight" };
    if (!isHoldingCapacity(b, now)) return { kind: "expired" };
    return null; // promovible
  };

  let row = await read();
  const early = classify(row, new Date());
  if (early || !row) return early ?? { kind: "not-public" };

  await lockCapacityWindow(tx, {
    tenantId: o.tenantId,
    practitionerId: row.practitionerId,
    serviceId: row.serviceId,
    start: row.scheduledFor,
    end: new Date(row.scheduledFor.getTime() + row.durationMin * 60_000),
  });
  // Dos vueltas: la segunda cubre un write ajeno que solo movió `updatedAt` (p. ej. la recepción editó la nota) y
  // dejó el hold promovible. Profesional, servicio y horario de un PENDING público no los cambia nadie sin pasar por
  // la agenda, que toma este mismo lock: el lock de arriba sigue siendo el correcto.
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = new Date();
    if (attempt > 0) {
      row = await read();
      const verdict = classify(row, now);
      if (verdict || !row) return verdict ?? { kind: "not-public" };
    }
    const b: Row = row!;
    const res = await tx.booking.updateMany({
      where: {
        id: b.id,
        tenantId: o.tenantId,
        updatedAt: b.updatedAt,
        status: "PENDING",
        paymentStatus: { in: ["UNPAID", "FAILED"] },
        idempotencyKey: { startsWith: "pub:" },
        createdAt: { gte: new Date(now.getTime() - PUBLIC_HOLD_CAPACITY_MS) },
        NOT: [{ payment: { is: { status: "AUTHORIZED" } } }, { onlineCharges: { some: LIVE_TURNERO_CHARGE } }],
      },
      data: { status: "CONFIRMED", paymentStatus: "UNPAID" },
    });
    if (res.count === 1) {
      return { kind: "promoted", ref: { id: b.id, practitionerId: b.practitionerId, scheduledFor: b.scheduledFor, roomId: b.roomId } };
    }
  }
  // Dos carreras seguidas: se informa lo que hay, sin escribir.
  return classify(await read(), new Date()) ?? { kind: "expired" };
}

// ──────────────────────────────────────────────────────────────────────
// PP · CLAIM-TRN: turnero con sesión, prueba de reclamo y mail al paciente (plan §33, C-PP3, R7, K-MAIL)
// ──────────────────────────────────────────────────────────────────────

/** «Para mí» con una sesión que no sirve (vencida, staff, superadmin, deshabilitada, sin verificar). */
export const TURNERO_SELF_SESSION_ERROR = "Tu sesión venció. Ingresá de nuevo o reservá como invitado.";

export type TurneroSelf = {
  user: { id: string; email: string; emailVerified: true };
  /** La ficha VIVA vinculada a la cuenta en este consultorio (la usa «Para mí», identidad bloqueada), o null. */
  linkedPatientId: string | null;
};

/**
 * «Para mí» (C-PP3, D-PP-10): la cuenta del portal que reserva. Con GoTrue (`getVerifiedSessionUser`, trae
 * `email_confirmed_at`) y la elegibilidad de C-PP1 (`portalAccountEligibility`: nunca staff, superadmin, deshabilitada
 * ni sin verificar). null = no hay una cuenta de paciente usable: el submit corta con `TURNERO_SELF_SESSION_ERROR`
 * antes de escribir (la identidad del turno no puede quedar «a medias» entre la cuenta y lo tipeado).
 * Solo se llama con `forWhom: "self"`: el turnero anónimo no paga el round-trip a GoTrue.
 */
export async function resolveTurneroSelf(tenantId: string): Promise<TurneroSelf | null> {
  const u = await getVerifiedSessionUser();
  if (!u?.email || !u.emailConfirmedAt) return null;
  const user = { id: u.id, email: u.email.trim().toLowerCase(), emailVerified: true as const };
  if ((await portalAccountEligibility(user)) !== "ok") return null;
  // ES4-D4: la archivada no cuenta (el portal tampoco la muestra); el CAS la libera si hay que crear otra.
  const linked = await prisma.patient.findFirst({
    where: { tenantId, userId: u.id, archivedAt: null },
    select: { id: true },
  });
  return { user, linkedPatientId: linked?.id ?? null };
}

/**
 * Reintento (misma key) de un alta que ya escribió: ¿el turno es el que creó la ficha online? Mismo criterio que
 * `PublicPatientResolution.claimable`, leído de la base: la ficha tiene `selfCreatedAt`, sin vínculo ni archivo, y su
 * PRIMER turno (por alta) es este. Solo para volver a dejar la cookie que la respuesta perdida no llegó a dejar.
 */
export async function isClaimableTurneroBooking(tenantId: string, bookingId: string): Promise<{ patientId: string } | null> {
  const b = await prisma.booking.findFirst({
    where: { id: bookingId, tenantId },
    select: {
      idempotencyKey: true,
      patientId: true,
      patient: { select: { selfCreatedAt: true, userId: true, archivedAt: true } },
    },
  });
  if (!b?.patientId || !b.patient || !b.idempotencyKey.startsWith("pub:")) return null;
  if (b.patient.selfCreatedAt === null || b.patient.userId !== null || b.patient.archivedAt !== null) return null;
  const first = await prisma.booking.findFirst({
    where: { tenantId, patientId: b.patientId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  return first?.id === bookingId ? { patientId: b.patientId } : null;
}

const PATIENT_MAIL_TENANT_SELECT = {
  slug: true,
  name: true,
  palette: true,
  logoStorageKey: true,
  logoUpdatedAt: true,
  whatsapp: true,
  phone: true,
  publicEmail: true,
  portalCancelMinMinutes: true,
  portalRescheduleMinMinutes: true,
} as const;
type PatientMailTenant = Prisma.TenantGetPayload<{ select: typeof PATIENT_MAIL_TENANT_SELECT }>;

export type PatientNotifyOpts = {
  /** La ficha la creó este flujo del turnero (`claimable`): el CTA de cuenta lleva el token de reclamo. */
  claim: boolean;
  /** `none` = reserva con sesión («Para mí» / «Para otra persona»): sin CTA de cuenta. */
  signup: "auto" | "none";
  /** «Para mí»: el email de la cuenta si la ficha no tiene. */
  fallbackTo?: string | null;
  now?: Date;
  /**
   * Lo que el caller ya leyó, para no pagarlo de nuevo (el submit lee la fila ENTERA del consultorio al empezar):
   * `tenant` evita una sentencia; `noPaidCharges` = el alta no creó cobro, así que no puede haber seña pagada todavía.
   */
  hint?: { tenant?: PatientMailTenant; noPaidCharges?: boolean };
};

/** Tope del mail de confirmación al paciente: el submit lo ESPERA (como el aviso al profesional, CF2) antes de responder. */
export const PATIENT_NOTIFY_TIMEOUT_MS = 3000;

export type PatientNotifyOutcome = {
  status: "sent" | "skipped" | "failed" | "timeout" | "error";
  reason?: "not-found" | "not-online" | "no-recipient" | "transport";
};

/**
 * Mail de CONFIRMACIÓN al paciente de un turno online (K-MAIL «Por sesión» → CLAIM-TRN; R7, R9/R11, D-PP-21, C-PP6).
 *
 * Lo llama `submitPublicBooking` después del commit que dejó el turno CONFIRMED (y la promoción de un PENDING legado);
 * el webhook de Mercado Pago, cuando un REQUIRED se confirma con el pago (mismo criterio que el aviso al profesional;
 * handoff a su dueño). Solo turnos CONFIRMED con key `pub:`: uno de la agenda nunca recibe este mail.
 *
 *   - `to`: `Patient.email`; si no tiene y la reserva fue «Para mí», el email de la cuenta (`fallbackTo`); HF-TRN: si
 *     tampoco, el email tipeado del snapshot del turno (`guestEmail`, ficha existente sin email; sin CTA de cuenta). Sin
 *     ninguno, no hay mail (el resultado del turnero muestra el link de gestión para guardar, R7).
 *   - `manageUrl`: `bookingManageLinkPath(id, signBookingManageToken(...))` (C-PP4); `icsToken`: el token de SOLO
 *     LECTURA del `.ics` (M5); el link lo arma `buildPatientBookingMail`.
 *   - `signupUrl`: solo si la ficha no tiene cuenta y la reserva no fue con sesión (`signup: "auto"`). Con
 *     `claim: true` (la ficha la creó este flujo del turnero) es `portalClaimEntry(token del mail)` (M4); si el turno ya
 *     llegó (`makePortalClaimMailToken` da null) o la ficha no es reclamable, el ingreso común `portalSignIn({ slug })`.
 *   - `deposit`: lo PAGADO por Mercado Pago imputado a este turno (null sin seña pagada); `windows`: los plazos
 *     EFECTIVOS del profesional del turno (BC3, C-AUS1/D-AUS-5: los suyos o los del consultorio; NULL = apagado; 1
 *     sentencia en paralelo con la de la seña); turno de tratamiento sin plazo de cancelar (decisión 7);
 *     `refundOnCancel` solo con seña pagada y la cuenta de cobro ACTIVE (C-PP-M2).
 *   - Todos los links con `NEXT_PUBLIC_APP_URL` (nunca el host del request); el DTO va por la allow-list de K-MAIL.
 *
 * Nunca tira y tiene tope propio (`PATIENT_NOTIFY_TIMEOUT_MS`). Log `booking.patient_notify`: ids y resultado, nunca
 * el email, el nombre ni los tokens.
 */
export async function notifyPatientOfOnlineBooking(
  tenantId: string,
  bookingId: string,
  opts: PatientNotifyOpts
): Promise<PatientNotifyOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<PatientNotifyOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ status: "timeout" }), PATIENT_NOTIFY_TIMEOUT_MS);
    });
    const out = await Promise.race([
      sendPatientConfirmation(tenantId, bookingId, opts).catch((err): PatientNotifyOutcome => {
        // Solo el nombre del error: el mensaje de Prisma puede citar valores de la fila.
        logger.warn("booking.patient_notify_error", { tenantId, bookingId, error: err instanceof Error ? err.name : "unknown" });
        return { status: "error" };
      }),
      timeout,
    ]);
    try {
      logger[out.status === "sent" || out.status === "skipped" ? "info" : "warn"]("booking.patient_notify", {
        tenantId,
        bookingId,
        ...out,
      });
    } catch {
      // Loguear nunca rompe la reserva.
    }
    return out;
  } catch {
    return { status: "error" };
  } finally {
    clearTimeout(timer);
  }
}

async function sendPatientConfirmation(
  tenantId: string,
  bookingId: string,
  opts: PatientNotifyOpts
): Promise<PatientNotifyOutcome> {
  const b = await prisma.booking.findFirst({
    where: { id: bookingId, tenantId },
    select: {
      status: true,
      idempotencyKey: true,
      scheduledFor: true,
      durationMin: true,
      programId: true,
      patientId: true,
      practitionerId: true,
      patient: { select: { firstName: true, email: true, userId: true } },
      // HF-TRN: el snapshot del turnero, para la ficha existente SIN email (`patientMailRecipient`).
      guestEmail: true,
      guestName: true,
      practitioner: { select: { user: { select: { fullName: true } } } },
      location: { select: { name: true, address: true, addressLine2: true, city: true, province: true } },
      // Con la fila del consultorio en el hint, la relación no se lee (Prisma 5 la trae con un SELECT aparte).
      ...(opts.hint?.tenant ? {} : { tenant: { select: PATIENT_MAIL_TENANT_SELECT } }),
    },
  });
  if (!b || !b.patientId || !b.patient) return { status: "skipped", reason: "not-found" };
  const tenantRow: PatientMailTenant | undefined = opts.hint?.tenant ?? (b as { tenant?: PatientMailTenant }).tenant;
  if (!tenantRow) return { status: "skipped", reason: "not-found" };
  if (b.status !== "CONFIRMED" || !b.idempotencyKey.startsWith("pub:")) return { status: "skipped", reason: "not-online" };
  // HF-TRN (decisión de Martin del 29-nov): la ficha (o la cuenta de «Para mí»); si la ficha existente no tiene email, el
  // email TIPEADO del snapshot del turno (`guestEmail`), sin escribirlo en la ficha (H4), saludando con el nombre tipeado
  // y sin link de reclamo. Antes esa reserva no mandaba nada y el resultado no prometía el mail.
  const recipient = patientMailRecipient({
    patientEmail: b.patient.email ?? opts.fallbackTo,
    patientFirstName: b.patient.firstName,
    guestEmail: b.guestEmail,
    guestName: b.guestName,
  });
  const to = recipient.to;
  if (!to) return { status: "skipped", reason: "no-recipient" };

  // Seña PAGADA imputada a este turno (turno efectivo = COALESCE(imputedBookingId, bookingId), M26) y, en paralelo, los
  // plazos EFECTIVOS del profesional del turno (BC3, C-AUS1: COALESCE del suyo con el del consultorio).
  const [paid, policy] = await Promise.all([
    opts.hint?.noPaidCharges
      ? Promise.resolve([])
      : prisma.onlineCharge.findMany({
          where: {
            tenantId,
            status: "PAID",
            OR: [{ imputedBookingId: bookingId }, { bookingId, imputedBookingId: null }],
          },
          select: { amountCents: true, mpAccount: { select: { status: true } } },
        }),
    loadEffectiveBookingPolicyInTx(prisma, tenantId, b.practitionerId),
  ]);
  // El profesional siempre es del consultorio (FK compuesta); si no apareciera, los plazos del consultorio (como antes).
  const cancelMinMinutes = policy ? policy.cancelMinMinutes : tenantRow.portalCancelMinMinutes;
  const rescheduleMinMinutes = policy ? policy.rescheduleMinMinutes : tenantRow.portalRescheduleMinMinutes;
  const paidCents = paid.reduce((acc, c) => acc + c.amountCents, 0);

  const appUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "");
  const ids = { bookingId, patientId: b.patientId, tenantId, scheduledFor: b.scheduledFor, now: opts.now };
  const manageUrl = `${appUrl}${bookingManageLinkPath(bookingId, signBookingManageToken(ids))}`;
  const icsToken = signBookingIcsToken(ids);
  let signupUrl: string | null = null;
  if (opts.signup === "auto" && b.patient.userId === null && !recipient.viaGuest) {
    const claimToken = opts.claim ? makePortalClaimMailToken(ids) : null;
    signupUrl = `${appUrl}${claimToken ? portalClaimEntry(claimToken) : portalSignIn({ slug: tenantRow.slug })}`;
  }
  const t = tenantRow;
  const logoPath =
    isSiteSlugShape(t.slug) && !RESERVED_SLUGS.has(t.slug) ? siteLogoUrl(t.slug, t.logoStorageKey, t.logoUpdatedAt) : null;
  const event: PatientBookingMailEvent = {
    type: "confirmed",
    manageUrl,
    icsToken,
    signupUrl,
    deposit: paidCents > 0 ? { paidCents, remainingCents: null } : null,
    windows: {
      rescheduleMinMinutes,
      // Decisión 7: un turno de tratamiento no se cancela desde el portal (se avisa).
      cancelMinMinutes: b.programId ? null : cancelMinMinutes,
      refundOnCancel: paidCents > 0 && paid.every((c) => c.mpAccount.status === "ACTIVE"),
    },
    // BC3 (C-AUS10): el aviso de la política DEL PROFESIONAL (copy único). La seña solo se nombra si la pagó; un turno
    // de tratamiento no se cancela desde la app ni tiene cargo (decisión 7, E9). La multa en % va como «X % del precio
    // de la sesión» (§H-8: acá no se lee la cotización de un particular).
    notice: policy
      ? bookingPolicyNotice({
          cancelMinMinutes: b.programId ? null : policy.cancelMinMinutes,
          rescheduleMinMinutes: policy.rescheduleMinMinutes,
          deposit: paidCents > 0 ? policy.deposit : { ...policy.deposit, mode: "OFF" },
          absenceFee: b.programId ? null : policy.absenceFee,
        })
      : null,
  };
  const loc = b.location;
  const mail = buildPatientBookingMail(
    {
      tenantId,
      bookingId,
      to,
      patientFirstName: recipient.firstName,
      clinic: {
        name: t.name,
        logoUrl: logoPath ? `${appUrl}${logoPath}` : null,
        palette: t.palette,
        whatsappE164: toWhatsAppE164(t.whatsapp),
        phone: t.phone,
        replyTo: t.publicEmail,
      },
      practitionerName: publicPractitionerName(b.practitioner.user.fullName),
      scheduledFor: b.scheduledFor,
      durationMin: b.durationMin,
      location: loc
        ? { name: loc.name, address: [loc.address, loc.addressLine2, loc.city, loc.province].filter(Boolean).join(", ") || null }
        : null,
    },
    event,
    { appUrl }
  );
  if (!mail) return { status: "skipped", reason: "no-recipient" };
  const r = await sendEmail({ ...mail });
  if (r.ok) return { status: "sent" };
  return r.skipped ? { status: "skipped", reason: "transport" } : { status: "failed", reason: "transport" };
}
