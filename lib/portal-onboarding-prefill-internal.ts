/**
 * CF6d QF-PORT (C-QF-PORT, §37.1 ítem 6a) · la precarga de «Completá tus datos» (`/portal/incorporacion`).
 *
 * El bug: el portal le pedía nombre, apellido, DNI y celular a un paciente que el consultorio ya tenía cargado (y que
 * llegó con la invitación): la página nunca leía `Patient` (feedback del cliente del 18-nov). Ahora precarga desde la
 * ficha **ya vinculada** a la cuenta, editable.
 *
 * Regla de privacidad (literal del contrato): la fuente permitida es SOLO `Patient` con `userId = me.id` y `archivedAt
 * IS NULL`, con `me` de `getPortalUser()` (verificado, no denegado: lo chequea la página antes de llamar). Nunca por
 * email (una ficha con el mismo email puede ser de un familiar que comparte la casilla), ni por el token de la
 * invitación, ni por `ks_claim`, ni por un `PortalLinkRequest` PENDING (lo decide el consultorio): ninguno de esos prueba
 * que la ficha sea de esta persona; el vínculo sí (lo hizo el inicio de sesión con el email verificado o el consultorio
 * al aceptar el pedido, AUDIT §5.8).
 *
 * Orden, campo por campo: los valores propios de `PatientUserProfile` → la ficha vinculada → el nombre de Google (solo
 * nombre y apellido). Ficha vinculada = la del consultorio del `slug` de `next` (`clinicPathParts`: un link directo a
 * un turno trae el consultorio); si no hay slug o no es de ninguna de sus fichas, solo si tiene **exactamente una**: con
 * dos o más, elegir una sería adivinar (el DNI de un consultorio puede estar mal cargado y el otro bien).
 *
 * Qué NO se precarga: la fecha de nacimiento. Viaja en un campo oculto (el schema de ACC es «reemplazo completo») que la
 * persona no ve: si saliera de la ficha, se guardaría en la cuenta un dato que nunca revisó. Solo sale de la cuenta.
 *
 * Costo: +1 sentencia (un SELECT con JOIN a Tenant para comparar el slug, LIMIT 2), y solo cuando la página muestra la
 * incorporación. Canal service, como la lectura de `PatientUserProfile` de la página: la única barrera es el `userId` de
 * la sesión verificada. Logs sin PHI (C-PP6): si la lectura falla, solo el nombre del error y la precarga se omite (la
 * incorporación sigue andando, como antes de CF6d). D-PP-12 no cambia: esto solo LEE; al guardar no se propaga nada al
 * consultorio (`propagateToSlugs: []` en la action).
 */
import "server-only";
import { prismaService } from "@/lib/db";
import { logger } from "@/lib/logger";
import { clinicPathParts } from "@/lib/portal-paths";
import { formatPhoneNational, parsePhone } from "@/lib/phone";
import type { OnboardingInitial } from "@/components/portal/auth/onboarding-form";

/** La fila de `PatientUserProfile` que la página ya leyó (para el gate legal): no se vuelve a leer. */
export type OnboardingProfileRow = {
  firstName: string | null;
  lastName: string | null;
  documentId: string | null;
  /** HF-PASS (M42e): opcional en el tipo (una lectura sin la columna no precarga el pasaporte). */
  passport?: string | null;
  phone: string | null;
  dateOfBirth: Date | null;
  updatedAt: Date;
} | null;

/** Los campos que se precargan de la ficha vinculada (nunca la fecha de nacimiento). */
export type LinkedPatientPrefill = {
  firstName: string;
  lastName: string;
  documentId: string | null;
  /** HF-PASS (M42e): el pasaporte de la ficha vinculada, como el DNI. */
  passport: string | null;
  phone: string | null;
};

/** «Lucía Fernández» → nombre «Lucía», apellido «Fernández» (solo como precarga: la persona lo corrige). */
export function splitFullName(full: string | null): { firstName: string; lastName: string } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

/**
 * El celular de la ficha en la forma del form (que ya muestra «+54» delante y pide «con código de área, sin 0 ni 15»):
 * un celular AR (`+5491150234417`, o cargado a mano como `011 15 5023-4417`) → «11 5023-4417». Lo demás (un fijo, un
 * número de afuera) va tal cual, recortado: se ve como lo cargó el consultorio y la persona lo corrige.
 */
export function prefillPhone(raw: string | null): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  // GA WA2 TEL-U-SHOW: mismo comportamiento que con los shims (`toArMobileE164` + `formatArPhone`): solo un celular AR
  // pasa a la forma nacional; un extranjero o un fijo van tal cual (el form de la incorporación pide celular).
  const p = parsePhone(s);
  if (!p.ok || p.kind !== "mobile") return s;
  return formatPhoneNational(p.e164);
}

/**
 * La ficha vinculada que vale para precargar, o null. UNA sentencia: las fichas vivas de la cuenta (LIMIT 2, la del slug
 * primero). Con el slug de `next` y una ficha en ese consultorio → esa; si no, solo si hay exactamente una.
 */
export async function loadLinkedPatientPrefill(userId: string, next: string): Promise<LinkedPatientPrefill | null> {
  if (!userId) return null;
  const slug = clinicPathParts(next)?.slug ?? null;
  type Row = {
    firstName: string;
    lastName: string;
    documentId: string | null;
    passport: string | null;
    phone: string | null;
    inSlug: boolean;
  };
  let rows: Row[];
  try {
    rows = await prismaService.$queryRaw<Row[]>`
      SELECT p."firstName", p."lastName", p."documentId", p."passport", p."phone",
             COALESCE(t."slug" = ${slug}, false) AS "inSlug"
        FROM "Patient" p
        JOIN "Tenant" t ON t."id" = p."tenantId"
       WHERE p."userId" = ${userId}
         AND p."archivedAt" IS NULL
       ORDER BY 6 DESC, p."createdAt" ASC, p."id" ASC
       LIMIT 2`;
  } catch (e) {
    logger.warn("portal.onboarding.prefill_failed", { name: e instanceof Error ? e.name : typeof e });
    return null;
  }
  const pick = rows[0]?.inSlug ? rows[0] : rows.length === 1 ? rows[0] : null;
  if (!pick) return null;
  return {
    firstName: pick.firstName.trim(),
    lastName: pick.lastName.trim(),
    documentId: pick.documentId?.trim() || null,
    passport: pick.passport?.trim() || null,
    phone: prefillPhone(pick.phone),
  };
}

const own = (v: string | null | undefined): string | null => (v && v.trim() ? v : null);

/**
 * Puro: arma la precarga con el orden del contrato, campo por campo (los valores propios de la cuenta ganan; lo que la
 * cuenta no tiene sale de la ficha vinculada; el nombre de Google solo si no hay ninguna de las dos).
 */
export function onboardingInitialFrom(
  profile: OnboardingProfileRow,
  linked: LinkedPatientPrefill | null,
  googleFullName: string | null
): OnboardingInitial {
  const google = splitFullName(googleFullName);
  return {
    firstName: own(profile?.firstName) ?? own(linked?.firstName) ?? google.firstName,
    lastName: own(profile?.lastName) ?? own(linked?.lastName) ?? google.lastName,
    documentId: own(profile?.documentId) ?? linked?.documentId ?? "",
    passport: own(profile?.passport) ?? linked?.passport ?? "",
    phone: own(profile?.phone) ?? linked?.phone ?? "",
    // `@db.Date`: medianoche UTC, se lee con toISOString (AUDIT §5.11). Solo de la cuenta (ver la cabecera).
    dateOfBirth: profile?.dateOfBirth ? profile.dateOfBirth.toISOString().slice(0, 10) : null,
    expectedUpdatedAt: profile ? profile.updatedAt.toISOString() : null,
  };
}

/** Lo que llama `page.tsx`: la ficha vinculada (+1 sentencia) y el armado. */
export async function loadOnboardingInitial(input: {
  userId: string;
  googleFullName: string | null;
  next: string;
  profile: OnboardingProfileRow;
}): Promise<OnboardingInitial> {
  const linked = await loadLinkedPatientPrefill(input.userId, input.next);
  return onboardingInitialFrom(input.profile, linked, input.googleFullName);
}
