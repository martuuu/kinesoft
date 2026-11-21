/**
 * Escrituras de SOPORTE permitidas (BO2-E, contrato C-BO4, plan §19.5; decisión 3 de Martin).
 *
 * Un superadmin «como soporte» está en solo lectura en TODO el consultorio (el request lleva `readOnly` y
 * `runWithRls` abre las tx con `transaction_read_only`), salvo en Configuración, donde «puede crear y modificar
 * (usuarios/equipo, obras sociales, servicios, sedes/salas, horarios, datos del consultorio, turnero) para ayudar al
 * consultorio». La excepción es una allowlist ESTÁTICA, no una capability: así una action nueva nunca queda
 * habilitada para soporte por accidente (tiene que entrar acá a mano, y el guard
 * `tests/unit/support-writable.test.ts` exige que viva en un archivo de Configuración).
 *
 * Nombres `"<archivo>#<export>"`.
 *
 * Fuera a propósito:
 *  - `lib/tenant-settings.ts#setSharedPatientView`: cambia QUIÉN ve la historia clínica; soporte no tiene acceso
 *    clínico y no debería poder abrirlo para otros.
 *  - `lib/time-blocks.ts`: bloqueos y candados son agenda, no Configuración (C-BO4).
 *  - `lib/practitioner-services.ts` / `lib/practitioner-payers.ts` (servicios y prestadoras por profesional): no
 *    están en la lista de archivos de C-BO4; se suman con su dueño si Martin lo pide.
 */
import { canWrite, effectiveMode } from "@/lib/tenant-access";
import { tenantAccessEnforcement } from "@/lib/env";
import { getRequestContext, runWithRequestContext, type RequestContext } from "@/lib/request-context";

/** Archivos de Configuración donde puede vivir una action `withSupportWritable` (C-BO4). */
export const SUPPORT_WRITABLE_FILES: ReadonlySet<string> = new Set([
  "lib/tenant-settings.ts",
  "lib/invitations.ts",
  "lib/insurers.ts",
  "lib/services.ts",
  "lib/locations.ts",
  "lib/rooms.ts",
  "lib/practitioner-schedule.ts",
  "lib/practitioner-public.ts",
  "lib/practitioner-self-settings.ts", // CF2 T-S3: solo la anticipación (el contacto y los avisos son personales)
  "lib/clinic-site-settings.ts", // GA SIT-S (D-SIT-18): el CONTENIDO del sitio; publicar nunca (lo corta la action)
  "lib/clinic-contact.ts", // GA SET-2S (C-SET8): el contacto del consultorio, que salió de «Sitio web»
]);

export const SUPPORT_WRITABLE_ACTIONS: ReadonlySet<string> = new Set([
  // Obras sociales
  "lib/insurers.ts#createInsurer",
  "lib/insurers.ts#updateInsurer",
  "lib/insurers.ts#addInsurerFromCatalog",
  "lib/insurers.ts#linkInsurerToPayer",
  // Servicios
  "lib/services.ts#createService",
  "lib/services.ts#updateService",
  // Sedes
  "lib/locations.ts#createLocation",
  "lib/locations.ts#updateLocation",
  "lib/locations.ts#setPrimaryLocation",
  "lib/locations.ts#archiveLocation",
  "lib/locations.ts#restoreLocation",
  // Salas
  "lib/rooms.ts#createRoom",
  "lib/rooms.ts#updateRoom",
  "lib/rooms.ts#archiveRoom",
  "lib/rooms.ts#restoreRoom",
  // Horarios por profesional
  "lib/practitioner-schedule.ts#savePractitionerWeek",
  "lib/practitioner-schedule.ts#upsertException",
  "lib/practitioner-schedule.ts#setPractitionerBookingCap", // T3e-2c: tope por intervalo del profesional (Horarios)
  "lib/practitioner-schedule.ts#setPractitionerAgendaRules", // CF-A: reglas de agenda del profesional (servicios a la vez, pasos)
  "lib/practitioner-public.ts#setPractitionerPublicBooking",
  "lib/practitioner-self-settings.ts#setPractitionerPublicLead", // CF2 D-CF2-8: anticipación del turnero del profesional (Horarios)
  // Datos del consultorio, horario del consultorio y turnero (handoff a BO2-D)
  "lib/tenant-settings.ts#setBusinessHours",
  "lib/tenant-settings.ts#setTenantBookingCap", // T3e-2c: tope por intervalo del consultorio
  "lib/tenant-settings.ts#setTenantAgendaRules", // CF-A: reglas de agenda del consultorio (pasos, anticipación del turnero)
  "lib/tenant-settings.ts#setPublicBookingEnabled",
  "lib/tenant-settings.ts#updateTenantBasics",
  // GA SET-2S (C-SET8.1): el contacto (teléfono, WhatsApp, email) se mudó de «Sitio web» a «Datos del consultorio»;
  // soporte lo sigue pudiendo cargar, como los demás datos del consultorio.
  "lib/clinic-contact.ts#updateClinicContact",
  // Sitio web (GA SIT-S, D-SIT-18; D-GA-3: «la puesta a punto la hacemos nosotros»): soporte edita textos,
  // interruptores, estilo e indicaciones por sede (el contacto, desde SET-2S, en `lib/clinic-contact.ts`). El interruptor de PUBLICAR no: si el guardado de un
  // soporte cambia `siteEnabled`, `updateSiteSettings` revierte la tx entera (`SupportCannotPublish`). Fuera a
  // propósito: `lib/clinic-site-request.ts` (pedir el Sitio es plata) y `lib/clinic-showcase-settings.ts` (aparecer en
  // `/consultorios` es publicar).
  "lib/clinic-site-settings.ts#updateSiteSettings",
  // Usuarios y equipo (handoff a BO2-B)
  "lib/invitations.ts#createInvitation",
  "lib/invitations.ts#resendInvitation",
  "lib/invitations.ts#regenerateInvitationUrl",
  "lib/invitations.ts#revokeInvitation",
  "lib/invitations.ts#changeMemberRole",
  "lib/invitations.ts#suspendMember",
  "lib/invitations.ts#reactivateMember",
  "lib/invitations.ts#sendMemberPasswordReset",
  // CZ-SEC (decisión 11 del 15-nov, «soporte en solo lectura en todo»; W3-REV-7 / INT-W2-H2 de BC4): nada de lo que va
  // a Archivados (BC4, `archivedAt`) entra acá. BC4 había dejado `archiveMember` (heredado de «Quitar») mientras
  // `archiveService`/`archiveInsurer`/`archiveException` quedaban afuera y `restoreArchived` no se abre para soporte:
  // soporte archivaba a alguien del equipo y su [Deshacer] rebotaba. Salió; lo fijan `[CZ-SEC1]` (integración: copy de
  // solo lectura sin escribir) y `[CZ-SEC5]` (unit). `archiveLocation`/`archiveRoom` de arriba son el «Inactiva» de
  // Sedes y Salas (`active = false`, C-BO4), no Archivados: quedan (CZ-SEC-H1 en wip-20/cz-hallazgos.md).
]);

export function isSupportWritableAction(name: string): boolean {
  return SUPPORT_WRITABLE_ACTIONS.has(name);
}

/**
 * C-BO4. Corre `fn` (el cuerpo de una action de Configuración) y, SOLO si el actor del request es de soporte, la
 * action está en la allowlist y el consultorio puede escribir con el modo efectivo, la corre en un marco del
 * request con `supportWritable` (así `runWithRls` y `assertWritable` lo dejan escribir).
 *
 * - Actor normal: `fn` tal cual (cero cambios de comportamiento; `withSupportWritable` no abre nada).
 * - Soporte en un consultorio en solo lectura por su suscripción (enforce): NO se habilita. `supportWritable`
 *   saltea el read-only de la tx entera, y soporte no puede escribir donde el propio OWNER no puede.
 * - Un nombre fuera de la lista es un error de programación: tira (el guard estático lo atrapa antes).
 *
 * `als.run` con una COPIA del marco y no mutar el del request: el flag vive solo lo que dura `fn` y no se filtra a
 * lo que el request haga después. `getActor` primero: es el que completa el marco (ver `primeRequestContext`).
 * Import dinámico de la sesión: este módulo lo importa el guard unitario sin arrastrar Prisma ni `next/headers`.
 */
export async function withSupportWritable<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!SUPPORT_WRITABLE_ACTIONS.has(name)) {
    throw new Error(`[support-writable] "${name}" no está en SUPPORT_WRITABLE_ACTIONS`);
  }
  const { tryGetActor } = await import("@/lib/session");
  const actor = await tryGetActor();
  if (!actor?.support) return fn();
  if (!canWrite(effectiveMode(actor.access.mode, tenantAccessEnforcement()))) return fn();
  const current = getRequestContext();
  const frame: RequestContext = {
    // Sin marco previo (no debería pasar: `tryGetActor` lo completa). El actor de soporte nunca tiene profesional.
    ...(current ?? { tenantId: actor.tenantId, userId: actor.userId, practitionerId: null }),
    supportSessionId: actor.support.sessionId,
    supportWritable: true,
  };
  return runWithRequestContext(frame, fn) as Promise<T>;
}
